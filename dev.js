#!/usr/bin/env node
// Development: runs the backend (server.js, restarted when it changes) and the
// Vite dev server together; Ctrl-C stops both.
//
//   npm run dev [-- <audio-dir>] [--out <dir>] [--labels] [--port 8080]
//
// Defaults to the validation set: audio from val/audio, results to val/results.

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)

const positional = args.filter((a, i) => !a.startsWith('--') && !['--out', '--port'].includes(args[i - 1]))
const portIdx = args.indexOf('--port')
const port = portIdx >= 0 ? args[portIdx + 1] : '8080'
const serverArgs = [...args]
if (positional.length === 0) serverArgs.unshift(path.join(here, 'val/audio'))
if (!args.includes('--out')) serverArgs.push('--out', path.join(here, 'val/results'))
if (portIdx < 0) serverArgs.push('--port', port)

const children = []
let stopping = false
function stop(code = 0) {
  if (stopping) return
  stopping = true
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM')
  process.exitCode = code
}

function run(name, cmd, cmdArgs, env = {}) {
  // Vite reads the terminal for its shortcuts (h + enter lists them), so don't run this with `&`.
  const c = spawn(cmd, cmdArgs, { cwd: here, stdio: 'inherit', env: { ...process.env, ...env } })
  c.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`[dev] ${name} exited (${signal ?? code}); stopping.`)
      stop(code || 1)
    }
  })
  children.push(c)
}

run('backend', process.execPath, ['--watch-path=server.js', 'server.js', ...serverArgs])
run('vite', process.execPath, [path.join(here, 'node_modules/vite/bin/vite.js')], { API: `http://localhost:${port}` })

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
