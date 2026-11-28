import { defineConfig, type Plugin } from 'vite'
import preact from '@preact/preset-vite'
import fs from 'node:fs'
import path from 'node:path'

function stampServiceWorker(): Plugin {
  return {
    name: 'stamp-service-worker',
    closeBundle() {
      const swPath = path.resolve(__dirname, 'dist/sw.js')
      if (!fs.existsSync(swPath)) return
      const buildStamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
      const content = fs.readFileSync(swPath, 'utf-8').replace(/__BUILD_STAMP__/g, buildStamp)
      fs.writeFileSync(swPath, content, 'utf-8')
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [preact(), stampServiceWorker()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
})
