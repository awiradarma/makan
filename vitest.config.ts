import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

const alias = { '@': path.resolve(__dirname, './src') }

// Date handling in the app is timezone sensitive (see the UTC off-by-one tests); pin it for determinism.
process.env.TZ = 'America/Chicago'

export default defineConfig({
  resolve: { alias },
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'text', 'html'],
      include: ['src/**/*.{ts,tsx}', 'functions/src/**/*.ts'],
      exclude: ['src/main.tsx', 'src/vite-env.d.ts', 'src/types/**'],
    },
    projects: [
      {
        // Frontend: pure libs, contexts, components and pages (jsdom + in-memory Firestore fake)
        plugins: [react()],
        resolve: { alias },
        test: {
          name: 'unit',
          environment: 'jsdom',
          include: ['tests/unit/**/*.test.{ts,tsx}'],
          setupFiles: ['tests/setup/unit.setup.ts'],
          restoreMocks: true,
          clearMocks: true,
        },
      },
      {
        // Cloud Functions handlers with mocked firebase-admin / Gemini.
        // functions/ has its own node_modules, so map its bare imports to those files so that
        // `vi.mock('firebase-admin')` etc. in tests targets the same module the sources import.
        resolve: {
          alias: {
            'firebase-functions/v2/https': path.resolve(
              __dirname,
              'functions/node_modules/firebase-functions/lib/v2/providers/https.js'
            ),
            'firebase-admin': path.resolve(__dirname, 'functions/node_modules/firebase-admin/lib/index.js'),
            '@google/generative-ai': path.resolve(
              __dirname,
              'functions/node_modules/@google/generative-ai/dist/index.js'
            ),
          },
        },
        test: {
          name: 'functions',
          environment: 'node',
          include: ['tests/functions/**/*.test.ts'],
          restoreMocks: true,
          clearMocks: true,
        },
      },
      {
        // Security rules; requires the Firebase emulators (see `npm run test:rules`)
        test: {
          name: 'rules',
          environment: 'node',
          include: ['tests/rules/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 20000,
          hookTimeout: 30000,
        },
      },
    ],
  },
})
