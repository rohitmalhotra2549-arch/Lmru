import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Allow the sandbox preview host (and any proxied host) to reach the dev server.
    allowedHosts: true,
    // P30: the LMRU Anthropic proxy runs beside the dev server (`proxy/anthropic-proxy.mjs`).
    // The app calls same-origin `/api/*`, so the browser never holds a key and never
    // talks to api.anthropic.com directly. A deployed build uses VITE_AI_PROXY_URL.
    proxy: {
      '/api': {
        target: process.env.LMRU_PROXY_TARGET ?? 'http://127.0.0.1:8787',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
    strictPort: false,
    watch: {
      // `cap sync` copies dist/ into android/app/src/main/assets/public and the
      // Android build writes into android/app/build — both inside the project
      // tree. Without this the dev server reloads on every one of those files,
      // which turns a healthy page into a reload loop mid-test.
      ignored: ['**/android/**', '**/dist/**', '**/.git/**'],
    },
  },
})
