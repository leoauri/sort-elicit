#!/usr/bin/env node
// Serves the sort & elicit app, the audio in one directory, and saves sessions.
//
//   node server.js <audio-dir> [--port 8080] [--out ./results] [--labels]
//   node server.js --config experiments.json [--port 8080] [--host 127.0.0.1]
//
// With --config, each experiment is served under its own sub-path (/<name>/),
// with its own audio and results directories; see README. The config file is
// re-read when it changes, so experiments can be added without a restart.
//
// Sounds are exposed under opaque ids (hash of the relative path), so file
// names don't leak into the interface unless labels are on.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const USAGE =
  'usage: node server.js <audio-dir> [--port 8080] [--out ./results] [--labels]\n' +
  '       node server.js --config experiments.json [--port 8080] [--host 127.0.0.1]'

function parseArgs(argv) {
  const opts = { port: 8080, host: undefined, out: path.resolve('results'), labels: false, dir: null, config: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port') opts.port = Number(argv[++i])
    else if (a === '--host') opts.host = argv[++i]
    else if (a === '--out') opts.out = path.resolve(argv[++i])
    else if (a === '--labels') opts.labels = true
    else if (a === '--config') opts.config = path.resolve(argv[++i])
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}\n${USAGE}`)
    else opts.dir = path.resolve(a)
  }
  if (!opts.dir === !opts.config) throw new Error(USAGE)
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

// An experiment: one audio directory, one results directory.
function loadExperiment({ dir, out, labels }) {
  const sounds = scan(dir).sort().map((rel) => ({
    id: crypto.createHash('sha1').update(rel).digest('hex').slice(0, 10),
    rel,
    abs: path.join(dir, rel),
  }))
  if (sounds.length < 3) throw new Error(`found ${sounds.length} audio files in ${dir}; need at least 3`)
  const byId = new Map(sounds.map((s) => [s.id, s]))
  if (byId.size !== sounds.length) throw new Error('sound id collision')
  fs.mkdirSync(out, { recursive: true })
  return {
    dir,
    out,
    count: sounds.length,
    byId,
    soundMap: Object.fromEntries(sounds.map((s) => [s.id, s.rel])),
    publicSounds: sounds.map((s) => (labels ? { id: s.id, name: path.basename(s.rel) } : { id: s.id })),
  }
}

// Experiments by sub-path name; the single-directory mode has one, named ''.
const NAME = /^[A-Za-z0-9_-]{1,64}$/
let experiments = new Map()
let configStamp = null

function loadConfig() {
  const base = path.dirname(opts.config)
  const raw = JSON.parse(fs.readFileSync(opts.config, 'utf8'))
  const next = new Map()
  for (const [name, c] of Object.entries(raw)) {
    try {
      if (!NAME.test(name)) throw new Error('name must be letters, digits, - or _')
      if (!c.audio || !c.out) throw new Error('needs "audio" and "out"')
      next.set(name, loadExperiment({
        dir: path.resolve(base, c.audio), out: path.resolve(base, c.out), labels: !!c.labels,
      }))
    } catch (e) {
      console.error(`experiment ${name}: ${e.message}; not served`)
    }
  }
  return next
}

// Re-read the config when the file changes; keep the last good one if it doesn't parse.
function refreshConfig() {
  let stat
  try { stat = fs.statSync(opts.config) } catch (e) {
    if (configStamp !== 'missing') console.error(`config ${opts.config}: ${e.message}`)
    configStamp = 'missing'
    return
  }
  const stamp = `${stat.mtimeMs}:${stat.size}`
  if (stamp === configStamp) return
  configStamp = stamp
  try {
    experiments = loadConfig()
    console.log(`config ${opts.config}:`)
    for (const [name, e] of experiments) console.log(`  /${name}/  ${e.count} sounds from ${e.dir} -> ${e.out}`)
  } catch (e) {
    console.error(`config ${opts.config}: ${e.message}; keeping the previous one`)
  }
}

if (opts.config) refreshConfig()
else {
  try {
    experiments.set('', loadExperiment(opts))
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}

const dist = path.join(here, 'dist')
const PID = /^[A-Za-z0-9_-]{1,64}$/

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
  let parts = url.pathname.split('/').filter(Boolean)

  let exp
  if (opts.config) {
    refreshConfig()
    exp = experiments.get(parts[0])
    if (!exp) return send(res, 404, 'Not found', 'text/plain')
    // The app uses relative URLs, so it must be loaded from /<name>/, not /<name>.
    if (parts.length === 1 && !url.pathname.endsWith('/')) {
      res.writeHead(301, { location: `/${parts[0]}/${url.search}` })
      return res.end()
    }
    parts = parts.slice(1)
  } else exp = experiments.get('')

  const sessionFile = (pid) => path.join(exp.out, `${pid}.json`)
  const logFile = (pid) => path.join(exp.out, `${pid}.log.jsonl`)

  if (parts[0] === 'audio' && parts.length === 2 && (req.method === 'GET' || req.method === 'HEAD')) {
    const s = exp.byId.get(parts[1])
    if (!s) return send(res, 404, { error: 'no such sound' })
    return serveFile(req, res, s.abs, AUDIO_TYPES[path.extname(s.abs).toLowerCase()])
  }

  if (parts[0] === 'api') {
    const pid = parts[2]
    if (parts[1] === 'session' && parts.length === 3 && PID.test(pid)) {
      if (req.method === 'GET') {
        let saved = null
        if (fs.existsSync(sessionFile(pid))) saved = JSON.parse(fs.readFileSync(sessionFile(pid), 'utf8')).state
        return send(res, 200, { sounds: exp.publicSounds, state: saved })
      }
      if (req.method === 'PUT') {
        const { state, summary } = JSON.parse(await readBody(req))
        const doc = { participant: pid, savedAt: new Date().toISOString(), audioDir: exp.dir, sounds: exp.soundMap, summary, state }
        writeAtomic(sessionFile(pid), JSON.stringify(doc, null, 1))
        return send(res, 200, { ok: true })
      }
    }
    if (parts[1] === 'log' && parts.length === 3 && PID.test(pid) && req.method === 'POST') {
      const events = JSON.parse(await readBody(req))
      if (!Array.isArray(events)) return send(res, 400, { error: 'expected array' })
      fs.mkdirSync(exp.out, { recursive: true })
      fs.appendFileSync(logFile(pid), events.map((e) => JSON.stringify(e) + '\n').join(''))
      return send(res, 200, { ok: true })
    }
    return send(res, 404, { error: 'not found' })
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' })
  if (!fs.existsSync(dist)) return send(res, 500, 'App not built: run `npm run build` (or use `npm run dev`).', 'text/plain')
  let file = path.join(dist, ...parts)
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html')
  return serveFile(req, res, file, STATIC_TYPES[path.extname(file)] ?? 'application/octet-stream')
}

http
  .createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err)
      if (!res.headersSent) send(res, 500, { error: String(err.message ?? err) })
    })
  })
  .listen(opts.port, opts.host, () => {
    const where = `http://${opts.host ?? 'localhost'}:${opts.port}`
    if (opts.config) console.log(`open ${where}/<experiment>/?p=<participant-id>`)
    else {
      const e = experiments.get('')
      console.log(`${e.count} sounds from ${e.dir}`)
      console.log(`results -> ${e.out}`)
      console.log(`open ${where}/?p=<participant-id>`)
    }
  })
