import { defineConfig, devices } from '@playwright/test';

// Throwaway rehearsal, never merged. The site runs as it is published: nobody answers at the address that was written
// into it while it was built, and the store is only behind its public name, which refuses too many requests.
export default defineConfig({
  testDir: './e2e/rehearsal',
  timeout: 240_000,
  workers: 1,
  fullyParallel: true,
  reporter: [['list']],
  webServer: [
    {
      command: 'bash ../scripts/ci/rehearsal-store.sh',
      url: 'http://127.0.0.1:8001/api/health/',
      timeout: 300_000,
    },
    {
      // By its number: until the script runs, the name still leads to the real site.
      command: 'bash ../scripts/ci/rehearsal-front.sh',
      url: 'https://127.0.0.1/api/health/',
      ignoreHTTPSErrors: true,
      timeout: 300_000,
    },
    {
      command: 'bash ../scripts/ci/rehearsal-site.sh',
      url: 'http://localhost:3001',
      timeout: 300_000,
    },
  ],
  projects: [
    {
      name: 'Desktop Chrome',
      use: { ...devices['Desktop Chrome'], ignoreHTTPSErrors: true },
    },
  ],
});
