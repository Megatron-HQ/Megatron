import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    globalSetup: ['./scripts/vitest-install-electron.mjs'],
    testTimeout: 20_000,
    // Setup that writes databases is as slow as a test on a busy CI machine.
    hookTimeout: 20_000
  }
})
