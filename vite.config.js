import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

const api = process.env.API ?? 'http://localhost:8080'

export default defineConfig({
  base: './', // relative asset URLs, so the app works under any sub-path
  plugins: [preact()],
  server: { host: true, proxy: { '/api': api, '/audio': api } },
})
