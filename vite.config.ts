import path from "path"
import { globSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'

// Test files run side by side, but never two at once in one Firefox. Each
// page Playwright opens there is a window of the same browser, and it raises
// a page's window for every mouse action, deactivating all the others. In a
// deactivated window the focused element is blurred, and Enter on a focused
// button no longer clicks it, though the key events still arrive. So a click
// in one file could blur a field halfway through another's typing, or make
// its Enter on a button do nothing (the edit dialog's date button, a scan
// into the add form's barcode field: tests that failed now and then). A
// Firefox for each share of the files, running them one at a time, keeps them
// apart. The last share also takes files added after this config was read.
const TEST_FILES = 'src/**/*.test.{ts,tsx}'
const testFiles = globSync(TEST_FILES, { cwd: __dirname })
  // Not the folders of failure screenshots, named after their test files.
  .filter((file) => statSync(path.join(__dirname, file)).isFile())
  .sort()
const firefoxes = Math.max(1, Math.min(4, availableParallelism() - 1))
const shares = Array.from({ length: firefoxes }, (_, i) =>
  testFiles.filter((_, j) => j % firefoxes === i),
)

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
    fileParallelism: false,
    browser: {
      enabled: true,
      // A zone west of UTC, whatever the machine's (CI runs in UTC): a
      // yyyy-MM-dd date read as UTC midnight is the day before there, so
      // date bugs that UTC hides fail here.
      provider: playwright({ contextOptions: { timezoneId: 'America/Chicago' } }),
      headless: true,
      instances: shares.map((share, i) => ({
        browser: 'firefox' as const,
        name: `firefox-${i + 1}`,
        ...(i < firefoxes - 1
          ? { include: share }
          : { include: [TEST_FILES], exclude: [...configDefaults.exclude, ...shares.slice(0, -1).flat()] }),
      })),
    },
    globals: true,
    setupFiles: './src/test/setup.ts',
  },
})
