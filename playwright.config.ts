import { defineConfig } from '@playwright/test';

/**
 * Browser integration tests: real AudioWorklet, OfflineAudioContext renders,
 * IndexedDB persistence, and the smoke test. They run against `vite preview`
 * with a non-root base path, so GitHub Pages subpath bugs show up locally.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:4173/combobulator/',
    browserName: 'chromium',
    launchOptions: {
      args: ['--autoplay-policy=no-user-gesture-required'],
    },
  },
  webServer: {
    command: 'BASE_PATH=/combobulator/ npm run build && npx vite preview --port 4173',
    url: 'http://localhost:4173/combobulator/',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
