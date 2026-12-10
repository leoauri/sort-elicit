#!/usr/bin/env node
// Serves the sort & elicit app, the audio in one directory, and saves sessions.
//
//   node server.js <audio-dir> [--port 8080] [--out ./results] [--labels]
//
// Sounds are exposed under opaque ids (hash of the relative path), so file
// names don't leak into the interface unless --labels is given.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

function parseArgs(argv) {
  const opts = { port: 8080, out: path.resolve('results'), labels: false, dir: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port') opts.port = Number(argv[++i])
    else if (a === '--out') opts.out = path.resolve(argv[++i])
    else if (a === '--labels') opts.labels = true
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else opts.dir = path.resolve(a)
  }
  if (!opts.dir) throw new Error('usage: node server.js <audio-dir> [--port 8080] [--out ./results] [--labels]')
  return opts
}

const opts = parseArgs(process.argv.slice(2))

const AUDIO_TYPES = {
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.webm': 'audio/webm',
}
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png',
}

function scan(dir, rel = '') {
  const out = []
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue
    const r = path.join(rel, ent.name)
    if (ent.isDirectory()) out.push(...scan(dir, r))
    else if (AUDIO_TYPES[path.extname(ent.name).toLowerCase()]) out.push(r)
  }
  return out
}

const sounds = scan(opts.dir).sort().map((rel) => ({
  id: crypto.createHash('sha1').update(rel).digest('hex').slice(0, 10),
  rel,
  abs: path.join(opts.dir, rel),
}))
if (sounds.length < 3) {
  console.error(`Found ${sounds.length} audio files in ${opts.dir}; need at least 3.`)
  process.exit(1)
}
const byId = new Map(sounds.map((s) => [s.id, s]))
if (byId.size !== sounds.length) throw new Error('sound id collision')
const soundMap = Object.fromEntries(sounds.map((s) => [s.id, s.rel]))
const publicSounds = sounds.map((s) => (opts.labels ? { id: s.id, name: path.basename(s.rel) } : { id: s.id }))

fs.mkdirSync(opts.out, { recursive: true })
const dist = path.join(here, 'dist')

const PID = /^[A-Za-z0-9_-]{1,64}$/
const sessionFile = (pid) => path.join(opts.out, `${pid}.json`)
const logFile = (pid) => path.join(opts.out, `${pid}.log.jsonl`)

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('body too large')); req.destroy() }
      else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

function serveFile(req, res, file, type) {
  const stat = fs.statSync(file)
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range)
  if (range) {
    const start = range[1] ? Number(range[1]) : stat.size - Number(range[2])
    const end = range[1] && range[2] ? Number(range[2]) : stat.size - 1
    res.writeHead(206, {
      'content-type': type, 'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1,
    })
    fs.createReadStream(file, { start, end }).pipe(res)
  } else {
    res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': stat.size })
    fs.createReadStream(file).pipe(res)
  }
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x')
  const parts = url.pathname.split('/').filter(Boolean)

  if (parts[0] === 'audio' && parts.length === 2 && (req.method === 'GET' || req.method === 'HEAD')) {
    const s = byId.get(parts[1])
    if (!s) return send(res, 404, { error: 'no such sound' })
    return serveFile(req, res, s.abs, AUDIO_TYPES[path.extname(s.abs).toLowerCase()])
  }

  if (parts[0] === 'api') {
    const pid = parts[2]
    if (parts[1] === 'session' && parts.length === 3 && PID.test(pid)) {
      if (req.method === 'GET') {
        let saved = null
        if (fs.existsSync(sessionFile(pid))) saved = JSON.parse(fs.readFileSync(sessionFile(pid), 'utf8')).state
        return send(res, 200, { sounds: publicSounds, state: saved })
      }
      if (req.method === 'PUT') {
        const { state, summary } = JSON.parse(await readBody(req))
        const doc = { participant: pid, savedAt: new Date().toISOString(), audioDir: opts.dir, sounds: soundMap, summary, state }
        writeAtomic(sessionFile(pid), JSON.stringify(doc, null, 1))
        return send(res, 200, { ok: true })
      }
    }
    if (parts[1] === 'log' && parts.length === 3 && PID.test(pid) && req.method === 'POST') {
      const events = JSON.parse(await readBody(req))
      if (!Array.isArray(events)) return send(res, 400, { error: 'expected array' })
      fs.mkdirSync(opts.out, { recursive: true })
      fs.appendFileSync(logFile(pid), events.map((e) => JSON.stringify(e) + '\n').join(''))
      return send(res, 200, { ok: true })
    }
    return send(res, 404, { error: 'not found' })
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' })
  if (!fs.existsSync(dist)) return send(res, 500, 'App not built: run `npm run build` (or use `npm run dev`).', 'text/plain')
  let file = path.join(dist, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''))
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html')
  return serveFile(req, res, file, STATIC_TYPES[path.extname(file)] ?? 'application/octet-stream')
}

http
  .createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err)
      if (!res.headersSent) send(res, 500, { error: String(err.message ?? err) })
    })
  })
  .listen(opts.port, () => {
    console.log(`${sounds.length} sounds from ${opts.dir}`)
    console.log(`results -> ${opts.out}`)
    console.log(`open http://localhost:${opts.port}/?p=<participant-id>`)
  })
