import './tests/env.ts'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    forceRerunTriggers: [
      '**/{web,server,domain,knowledge,evaluation,db,scripts,tests}/**/*.{ts,tsx,css,sql}',
      '**/{vite.config.ts,server.ts,package.json,index.html,vitest.config.ts}',
    ],
    include: ['tests/**/*.test.ts'],
    testTimeout: 18000,
    hookTimeout: 30000,
  },
})
