import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { setLogLevel } from 'firebase/firestore'

// expected PERMISSION_DENIED errors would otherwise flood the output
setLogLevel('silent')

export const PROJECT_ID = 'demo-makan'

/**
 * Shared bootstrap for rules tests. Requires the Firebase emulators to be running
 * (use `npm run test:rules`, which wraps vitest in `firebase emulators:exec`).
 */
export async function createRulesEnv(): Promise<RulesTestEnvironment> {
  const storageHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST || process.env.STORAGE_EMULATOR_HOST
  if (!process.env.FIRESTORE_EMULATOR_HOST || !storageHost) {
    throw new Error('Emulators not detected. Run the rules tests with `npm run test:rules`.')
  }
  return initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8') },
    storage: { rules: readFileSync(resolve(process.cwd(), 'storage.rules'), 'utf8') },
  })
}
