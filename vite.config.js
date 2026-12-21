import { execFileSync } from 'node:child_process'
import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

const api = process.env.API ?? 'http://localhost:8080'

// The commit the app is built from, for the event log; `-dirty` if files differ from it.
function version() {
  try {
    return execFileSync('git', ['describe', '--always', '--dirty', '--exclude=*'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  base: './', // relative asset URLs, so the app works under any sub-path
  define: { __APP_VERSION__: JSON.stringify(version()) },
  plugins: [preact()],
  server: { host: true, proxy: { '/api': api, '/audio': api } },
})
