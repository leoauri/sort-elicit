import { defineConfig, devices } from '@playwright/test'

const API = 18080, APP = 18081
const desktop = (name) => ({ ...devices[name], viewport: { width: 1000, height: 720 } })

// The app is served from source by Vite, so `dist` is neither used nor changed.
export default defineConfig({
  testDir: 'test/browser',
  fullyParallel: true,
  workers: 4,
  timeout: 20_000,
  use: { baseURL: `http://127.0.0.1:${APP}/`, trace: 'retain-on-failure' },
  projects: [
    { name: 'firefox', use: desktop('Desktop Firefox') },
    { name: 'chromium', use: desktop('Desktop Chrome') },
  ],
  webServer: [
    { command: `node test/browser/server.js ${API}`, url: `http://127.0.0.1:${API}/api/session/ready`, gracefulShutdown: { signal: 'SIGTERM', timeout: 2000 } },
    { command: `npx vite --host 127.0.0.1 --port ${APP} --strictPort`, url: `http://127.0.0.1:${APP}/`, env: { API: `http://127.0.0.1:${API}` } },
  ],
})
