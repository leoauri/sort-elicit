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
//
// Integer PCM WAVs are sent as FLAC (lossless, about half the size). The FLACs
// are made with ffmpeg in the background and cached in .cache/flac; a changed
// WAV is converted again. Without ffmpeg the WAVs are sent as they are.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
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

// --- WAV -> FLAC -------------------------------------------------------------

const flacDir = path.join(here, '.cache', 'flac')
let ffmpegMissing = false
const converting = new Map() // cache file -> Promise<boolean>
const failed = new Set() // cache files ffmpeg could not make; their WAVs are sent
const convertQueue = []
let convertRunning = 0

// Integer PCM of at most 24 bits, the WAVs FLAC holds exactly.
function wavIsFlacable(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const b = Buffer.alloc(64 * 1024)
    const n = fs.readSync(fd, b, 0, b.length, 0)
    if (n < 12 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return false
    for (let o = 12; o + 8 <= n; ) {
      const id = b.toString('ascii', o, o + 4)
      const size = b.readUInt32LE(o + 4)
      if (id === 'fmt ') {
        if (o + 8 + 16 > n) return false
        let format = b.readUInt16LE(o + 8)
        const channels = b.readUInt16LE(o + 10)
        const bits = b.readUInt16LE(o + 22)
        if (format === 0xfffe && size >= 40 && o + 8 + 26 <= n) format = b.readUInt16LE(o + 32)
        return format === 1 && [8, 16, 24].includes(bits) && channels >= 1 && channels <= 8
      }
      o += 8 + size + (size & 1)
    }
    return false
  } finally {
    fs.closeSync(fd)
  }
}

// The cache file for a WAV, or null if it isn't one FLAC holds exactly.
// Remembered per file until its size or modification time changes, so
// checking a whole experiment costs one stat per sound.
const flacTargets = new Map() // abs -> { stamp, out }
function flacTarget(abs) {
  if (path.extname(abs).toLowerCase() !== '.wav') return null
  const st = fs.statSync(abs)
  const stamp = `${st.size}\0${st.mtimeMs}`
  let t = flacTargets.get(abs)
  if (t?.stamp !== stamp) {
    const key = crypto.createHash('sha1').update(`${abs}\0${stamp}`).digest('hex')
    t = { stamp, out: wavIsFlacable(abs) ? path.join(flacDir, `${key}.flac`) : null }
    flacTargets.set(abs, t)
  }
  return t.out
}

function runFfmpeg(abs, out) {
  return new Promise((resolve) => {
    fs.mkdirSync(flacDir, { recursive: true })
    const tmp = `${out}.${process.pid}.tmp`
    const p = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', abs, '-map', '0:a:0', '-map_metadata', '-1',
      '-c:a', 'flac', '-compression_level', '8', '-f', 'flac', tmp], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    p.on('error', (e) => {
      if (e.code === 'ENOENT' && !ffmpegMissing) console.warn('ffmpeg not found: serving WAVs uncompressed')
      if (e.code === 'ENOENT') ffmpegMissing = true
      else console.error(`ffmpeg ${abs}: ${e.message}`)
      resolve(false)
    })
    p.on('close', (code) => {
      if (code === 0) {
        fs.renameSync(tmp, out)
        resolve(true)
      } else {
        if (code !== null) console.error(`ffmpeg ${abs}: exit ${code} ${err.trim()}`)
        fs.rmSync(tmp, { force: true })
        resolve(false)
      }
    })
  })
}

function pumpConversions() {
  while (convertRunning < 2 && convertQueue.length) {
    const job = convertQueue.shift()
    convertRunning++
    runFfmpeg(job.abs, job.out).then((ok) => {
      convertRunning--
      job.resolve(ok)
      pumpConversions()
    })
  }
}

// Resolves true once `out` exists. `urgent` jumps the queue (a listener waits).
function convert(abs, out, urgent = false) {
  if (fs.existsSync(out)) return Promise.resolve(true)
  if (ffmpegMissing || failed.has(out)) return Promise.resolve(false)
  let p = converting.get(out)
  if (!p) {
    p = new Promise((resolve) => convertQueue.push({ abs, out, resolve }))
    p.then((ok) => {
      converting.delete(out)
      if (!ok) failed.add(out)
    })
    converting.set(out, p)
  }
  if (urgent) {
    const i = convertQueue.findIndex((j) => j.out === out)
    if (i > 0) convertQueue.unshift(...convertQueue.splice(i, 1))
  }
  pumpConversions()
  return p
}

// The file to send for a sound: its FLAC when that exists (or can be made
// now) and is smaller, else the original.
async function audioFile(abs) {
  const original = { file: abs, type: AUDIO_TYPES[path.extname(abs).toLowerCase()] }
  const out = flacTarget(abs)
  if (!out) return original
  if (!(await convert(abs, out, true))) return original
  return fs.statSync(out).size < fs.statSync(abs).size ? { file: out, type: 'audio/flac' } : original
}

// Queue every WAV of an experiment that has no up-to-date FLAC. Run when the
// experiment loads and whenever a session is opened, so replaced WAVs are
// converted before anyone asks for them.
function prepareFlacs(exp) {
  for (const s of exp.byId.values()) {
    try {
      const out = flacTarget(s.abs)
      if (out) convert(s.abs, out)
    } catch (e) {
      console.error(`${s.abs}: ${e.message}`)
    }
  }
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
  const exp = {
    dir,
    out,
    count: sounds.length,
    byId,
    soundMap: Object.fromEntries(sounds.map((s) => [s.id, s.rel])),
    publicSounds: sounds.map((s) => (labels ? { id: s.id, name: path.basename(s.rel) } : { id: s.id })),
  }
  prepareFlacs(exp)
  return exp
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

// Files carry an ETag and `no-cache`: the browser keeps them but asks each
// time whether they changed, and gets an empty 304 when they haven't.
function serveFile(req, res, file, type) {
  const stat = fs.statSync(file)
  const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`
  const caching = { etag, 'cache-control': 'no-cache', 'last-modified': stat.mtime.toUTCString() }
  if (req.headers['if-none-match']?.split(/\s*,\s*/).some((t) => t.replace(/^W\//, '') === etag)) {
    res.writeHead(304, caching)
    return res.end()
  }
  const body = (opts) => (req.method === 'HEAD' ? res.end() : fs.createReadStream(file, opts).pipe(res))
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range)
  if (range) {
    const start = range[1] ? Number(range[1]) : stat.size - Number(range[2])
    const end = range[1] && range[2] ? Number(range[2]) : stat.size - 1
    res.writeHead(206, {
      ...caching, 'content-type': type, 'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1,
    })
    body({ start, end })
  } else {
    res.writeHead(200, { ...caching, 'content-type': type, 'accept-ranges': 'bytes', 'content-length': stat.size })
    body()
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
    const { file, type } = await audioFile(s.abs)
    return serveFile(req, res, file, type)
  }

  if (parts[0] === 'api') {
    const pid = parts[2]
    if (parts[1] === 'session' && parts.length === 3 && PID.test(pid)) {
      if (req.method === 'GET') {
        prepareFlacs(exp)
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
