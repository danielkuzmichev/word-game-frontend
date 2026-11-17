import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://host.docker.internal:8000',
        changeOrigin: true,
      },
      '/socket': {
        target: 'ws://host.docker.internal:8080',
        ws: true,
        changeOrigin: true,
      },
    },
  },
})
