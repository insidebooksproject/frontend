import path from "path"
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  test: {
    browser: {
      enabled: true,
      // A zone west of UTC, whatever the machine's (CI runs in UTC): a
      // yyyy-MM-dd date read as UTC midnight is the day before there, so
      // date bugs that UTC hides fail here.
      provider: playwright({ contextOptions: { timezoneId: 'America/Chicago' } }),
      headless: true,
      instances: [
        { browser: 'firefox' },
      ],
    },
    globals: true,
    setupFiles: './src/test/setup.ts',
  },
})
