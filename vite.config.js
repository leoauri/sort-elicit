import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

const api = process.env.API ?? 'http://localhost:8080'

export default defineConfig({
  plugins: [preact()],
  server: { proxy: { '/api': api, '/audio': api } },
})
