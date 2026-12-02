import { readFileSync } from 'node:fs'
import { env } from 'node:process'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ command }) => {
  if (command !== 'serve') return { plugins: [react()] }

  let apiPort = env.PORT
  if (!apiPort) {
    try {
      const backendEnv = new URL('../yunbarter-backend/.env', import.meta.url)
      apiPort = parseEnv(readFileSync(backendEnv, 'utf8')).PORT
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  return {
    plugins: [react()],
    server: {
      strictPort: true,
      proxy: { '/api': `http://127.0.0.1:${apiPort || 5000}` },
    },
  }
})
