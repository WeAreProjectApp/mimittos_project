import { defineConfig, devices } from '@playwright/test';

// Throwaway rehearsal, never merged. The site as it is published, in front of a store with nothing in its blog, and
// the same site in front of a store that nobody answers for.
export default defineConfig({
  testDir: './e2e/rehearsal',
  timeout: 240_000,
  workers: 1,
  fullyParallel: true,
  reporter: [['list']],
  webServer: [
    {
      command: 'bash ../scripts/ci/rehearsal-store.sh',
      url: 'http://127.0.0.1:8000/api/health/',
      timeout: 300_000,
    },
    {
      command: 'npm run start -- --port 3001',
      url: 'http://localhost:3001',
      timeout: 300_000,
      env: { CATALOG_API_ORIGIN: 'http://127.0.0.1:8000' },
    },
    {
      command: 'npm run start -- --port 3002',
      url: 'http://localhost:3002',
      timeout: 300_000,
      env: { CATALOG_API_ORIGIN: 'http://127.0.0.1:9' },
    },
  ],
  projects: [
    {
      name: 'Desktop Chrome',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
