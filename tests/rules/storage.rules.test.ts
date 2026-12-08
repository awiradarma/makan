import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { createRulesEnv } from './rulesEnv'

let env: RulesTestEnvironment

const storage = (uid?: string) =>
  uid ? env.authenticatedContext(uid).storage() : env.unauthenticatedContext().storage()
const bytes = (n = 4) => new Uint8Array(n).fill(1)
const jpeg = { contentType: 'image/jpeg' }

beforeAll(async () => {
  env = await createRulesEnv()
})
afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'profiles/p1'), {
      label: 'Family',
      owner_uid: 'u1',
      members: ['u1'],
    })
  })
})

async function seed(path = 'receipts/p1/seed.jpg') {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await uploadBytes(ref(ctx.storage(), path), bytes(), jpeg)
  })
}

describe('storage.rules: receipts', () => {
  it('lets a signed-in user upload a small image', async () => {
    await assertSucceeds(uploadBytes(ref(storage('u1'), 'receipts/p1/a.jpg'), bytes(), jpeg))
  })

  it('accepts nested paths under the profile folder', async () => {
    await assertSucceeds(uploadBytes(ref(storage('u1'), 'receipts/p1/2025/03/a.png'), bytes(), { contentType: 'image/png' }))
  })

  it('rejects anonymous uploads and reads', async () => {
    await seed()
    await assertFails(uploadBytes(ref(storage(), 'receipts/p1/a.jpg'), bytes(), jpeg))
    await assertFails(getBytes(ref(storage(), 'receipts/p1/seed.jpg')))
  })

  it('rejects non-image content types', async () => {
    await assertFails(uploadBytes(ref(storage('u1'), 'receipts/p1/a.pdf'), bytes(), { contentType: 'application/pdf' }))
    await assertFails(uploadBytes(ref(storage('u1'), 'receipts/p1/a.txt'), bytes(), { contentType: 'text/plain' }))
  })

  it('rejects images of 10 MiB or more but accepts just below', async () => {
    const limit = 10 * 1024 * 1024
    await assertSucceeds(uploadBytes(ref(storage('u1'), 'receipts/p1/big-ok.jpg'), bytes(limit - 1), jpeg))
    await assertFails(uploadBytes(ref(storage('u1'), 'receipts/p1/too-big.jpg'), bytes(limit), jpeg))
  })

  it('rejects anything outside receipts/<profile>/', async () => {
    await assertFails(uploadBytes(ref(storage('u1'), 'other/a.jpg'), bytes(), jpeg))
    await assertFails(uploadBytes(ref(storage('u1'), 'receipts-a.jpg'), bytes(), jpeg))
    await assertFails(getBytes(ref(storage('u1'), 'other/a.jpg')))
  })

  it('lets signed-in users read receipts', async () => {
    await seed()
    await assertSucceeds(getBytes(ref(storage('u1'), 'receipts/p1/seed.jpg')))
  })

  it("blocks reading another profile's receipts", async () => {
    await seed('receipts/p1/seed.jpg')
    await assertFails(getBytes(ref(storage('intruder'), 'receipts/p1/seed.jpg')))
  })

  it("blocks uploading into another profile's receipts folder", async () => {
    await assertFails(uploadBytes(ref(storage('intruder'), 'receipts/p1/injected.jpg'), bytes(), jpeg))
  })

  it('blocks uploading or reading receipts for a nonexistent profile', async () => {
    await seed('receipts/ghost/seed.jpg')
    await assertFails(uploadBytes(ref(storage('u1'), 'receipts/ghost/a.jpg'), bytes(), jpeg))
    await assertFails(getBytes(ref(storage('u1'), 'receipts/ghost/seed.jpg')))
  })

  it('allows profile members to delete their own receipts, but blocks strangers and anonymous users', async () => {
    await seed('receipts/p1/del.jpg')
    await assertFails(deleteObject(ref(storage(), 'receipts/p1/del.jpg')))
    await assertFails(deleteObject(ref(storage('intruder'), 'receipts/p1/del.jpg')))
    await assertSucceeds(deleteObject(ref(storage('u1'), 'receipts/p1/del.jpg')))
  })
})
