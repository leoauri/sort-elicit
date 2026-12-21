// The real backend, on made-up sounds, with results in a temporary directory
// that is removed at the end.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sort-elicit-test-'))

// A short tone as a float WAV: the server sends those as they are, so nothing
// ends up in the FLAC cache.
function tone(freq, rate = 8000, n = 1600) {
  const b = Buffer.alloc(44 + n * 4)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(32, 34)
  b.write('data', 36); b.writeUInt32LE(n * 4, 40)
  for (let i = 0; i < n; i++) b.writeFloatLE(0.1 * Math.sin((2 * Math.PI * freq * i) / rate), 44 + i * 4)
  return b
}

fs.mkdirSync(path.join(tmp, 'audio'))
for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(tmp, 'audio', `${i}.wav`), tone(220 + 60 * i))

const server = spawn(process.execPath, [path.join(root, 'server.js'), path.join(tmp, 'audio'),
  '--out', path.join(tmp, 'results'), '--host', '127.0.0.1', '--port', process.argv[2]], { stdio: 'inherit' })
server.on('exit', (code) => {
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(code ?? 0)
})
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.kill('SIGTERM'))
