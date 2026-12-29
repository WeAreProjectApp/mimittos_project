import { defineConfig } from '@playwright/test';

// Throwaway rehearsal, never merged: a count on the MySQL of this runner, with the tables of the store.
export default defineConfig({
  testDir: './e2e/rehearsal',
  timeout: 300_000,
  workers: 1,
  fullyParallel: true,
  reporter: [['list']],
  projects: [{ name: 'Desktop Chrome' }],
});
