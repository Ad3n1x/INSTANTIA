import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const sameOriginApi = env.VITE_API_URL === 'same-origin' || env.VITE_API_URL === '/'
  const proxy = sameOriginApi
    ? {
        '/api': {
          target: env.API_PROXY_TARGET || 'http://127.0.0.1:8787',
          changeOrigin: true,
        },
      }
    : undefined

  return {
    plugins: [react()],
    optimizeDeps: {
      // Keep Phonon's worker URL intact in development; prebundling rewrites it
      // to a nonexistent generic worker in Vite's dependency cache.
      exclude: ['phonon-tts'],
    },
    worker: {
      format: 'es',
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      allowedHosts: true,
      proxy,
    },
    preview: {
      host: '0.0.0.0',
      port: 4173,
      proxy,
    },
  }
})
