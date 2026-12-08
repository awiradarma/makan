import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore'
import { createRulesEnv } from './rulesEnv'

let env: RulesTestEnvironment

const OWNER = 'owner'
const MEMBER = 'member'
const STRANGER = 'stranger'

const db = (uid?: string) => (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore())

beforeAll(async () => {
  env = await createRulesEnv()
})
afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore()
    await setDoc(doc(fs, 'profiles/p1'), { label: 'Family', owner_uid: OWNER, members: [OWNER, MEMBER], inbound_token: 'tok-1' })
    await setDoc(doc(fs, 'profiles/p2'), { label: 'Other', owner_uid: 'someone', members: ['someone'], inbound_token: 'tok-2' })
    await setDoc(doc(fs, 'orders/o1'), { profile_id: 'p1', restaurant_name: 'A' })
    await setDoc(doc(fs, 'restaurants/r1'), { profile_id: 'p1', name: 'A' })
    await setDoc(doc(fs, 'food_items/f1'), { profile_id: 'p1', name: 'X' })
    await setDoc(doc(fs, 'processed_emails/m1'), { profile_id: 'p1' })
  })
})

describe('firestore.rules: profiles', () => {
  it('members can read their profile; strangers and anonymous users cannot', async () => {
    await assertSucceeds(getDoc(doc(db(OWNER), 'profiles/p1')))
    await assertSucceeds(getDoc(doc(db(MEMBER), 'profiles/p1')))
    await assertFails(getDoc(doc(db(STRANGER), 'profiles/p1')))
    await assertFails(getDoc(doc(db(), 'profiles/p1')))
  })

  it('allows the app\'s membership query and nothing broader', async () => {
    await assertSucceeds(getDocs(query(collection(db(MEMBER), 'profiles'), where('members', 'array-contains', MEMBER))))
    await assertFails(getDocs(collection(db(MEMBER), 'profiles')))
    // a stranger cannot read other people's profiles by lying about their uid
    await assertFails(getDocs(query(collection(db(STRANGER), 'profiles'), where('members', 'array-contains', MEMBER))))
  })

  it('lets a user create a profile they own and belong to', async () => {
    await assertSucceeds(
      setDoc(doc(db('newbie'), 'profiles/new'), { label: 'Mine', owner_uid: 'newbie', members: ['newbie'] })
    )
  })

  it('rejects creating a profile owned by somebody else', async () => {
    await assertFails(setDoc(doc(db('newbie'), 'profiles/x'), { owner_uid: 'someone', members: ['newbie'] }))
  })

  it('rejects creating a profile the creator is not a member of', async () => {
    await assertFails(setDoc(doc(db('newbie'), 'profiles/x'), { owner_uid: 'newbie', members: ['someone'] }))
  })

  it('rejects anonymous creation', async () => {
    await assertFails(setDoc(doc(db(), 'profiles/x'), { owner_uid: 'a', members: ['a'] }))
  })

  it('lets members update, but not strangers', async () => {
    await assertSucceeds(updateDoc(doc(db(MEMBER), 'profiles/p1'), { label: 'Renamed' }))
    await assertFails(updateDoc(doc(db(STRANGER), 'profiles/p1'), { label: 'Hacked' }))
    await assertFails(updateDoc(doc(db(), 'profiles/p1'), { label: 'Hacked' }))
  })

  it('only lets the owner delete a profile', async () => {
    await assertFails(deleteDoc(doc(db(MEMBER), 'profiles/p1')))
    await assertFails(deleteDoc(doc(db(STRANGER), 'profiles/p1')))
    await assertSucceeds(deleteDoc(doc(db(OWNER), 'profiles/p1')))
  })

  it('stops a non-owner member from reassigning ownership', async () => {
    await assertFails(updateDoc(doc(db(MEMBER), 'profiles/p1'), { owner_uid: MEMBER }))
    await assertFails(updateDoc(doc(db(OWNER), 'profiles/p1'), { owner_uid: MEMBER }))
  })

  it('stops any member or owner from rewriting the inbound email token', async () => {
    await assertFails(updateDoc(doc(db(MEMBER), 'profiles/p1'), { inbound_token: 'hijacked' }))
    await assertFails(updateDoc(doc(db(OWNER), 'profiles/p1'), { inbound_token: 'hijacked' }))
  })

  it('only lets the owner modify profile members and never drop the owner', async () => {
    await assertFails(updateDoc(doc(db(MEMBER), 'profiles/p1'), { members: [OWNER, MEMBER, STRANGER] }))
    await assertFails(updateDoc(doc(db(OWNER), 'profiles/p1'), { members: [MEMBER] }))
    await assertSucceeds(updateDoc(doc(db(OWNER), 'profiles/p1'), { members: [OWNER, MEMBER, STRANGER] }))
  })
})

describe.each(['orders', 'restaurants', 'food_items'])('firestore.rules: %s', (name) => {
  const seeded = name === 'orders' ? 'o1' : name === 'restaurants' ? 'r1' : 'f1'

  it('members can read; strangers and anonymous users cannot', async () => {
    await assertSucceeds(getDoc(doc(db(MEMBER), `${name}/${seeded}`)))
    await assertSucceeds(getDoc(doc(db(OWNER), `${name}/${seeded}`)))
    await assertFails(getDoc(doc(db(STRANGER), `${name}/${seeded}`)))
    await assertFails(getDoc(doc(db(), `${name}/${seeded}`)))
  })

  it('members can query their profile\'s documents; strangers cannot', async () => {
    await assertSucceeds(getDocs(query(collection(db(MEMBER), name), where('profile_id', '==', 'p1'))))
    await assertFails(getDocs(query(collection(db(STRANGER), name), where('profile_id', '==', 'p1'))))
    await assertFails(getDocs(collection(db(MEMBER), name)))
  })

  it('members can create documents in their profile', async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), `${name}/new`), { profile_id: 'p1', name: 'N' }))
  })

  it('rejects creating documents in profiles the user does not belong to', async () => {
    await assertFails(setDoc(doc(db(STRANGER), `${name}/new`), { profile_id: 'p1' }))
    await assertFails(setDoc(doc(db(MEMBER), `${name}/new`), { profile_id: 'p2' }))
  })

  it('rejects creating documents for a profile that does not exist', async () => {
    await assertFails(setDoc(doc(db(MEMBER), `${name}/new`), { profile_id: 'ghost' }))
  })

  it('rejects anonymous writes', async () => {
    await assertFails(setDoc(doc(db(), `${name}/new`), { profile_id: 'p1' }))
  })

  it('members can update and delete; strangers cannot', async () => {
    await assertFails(updateDoc(doc(db(STRANGER), `${name}/${seeded}`), { name: 'x' }))
    await assertFails(deleteDoc(doc(db(STRANGER), `${name}/${seeded}`)))
    await assertSucceeds(updateDoc(doc(db(MEMBER), `${name}/${seeded}`), { name: 'x' }))
    await assertSucceeds(deleteDoc(doc(db(MEMBER), `${name}/${seeded}`)))
  })

  it('lets any signed-in user read a missing document id (existence probe) — characterization', async () => {
    const snap = await assertSucceeds(getDoc(doc(db(STRANGER), `${name}/does-not-exist`)))
    expect(snap.exists()).toBe(false)
    await assertFails(getDoc(doc(db(), `${name}/does-not-exist`)))
  })

  it('stops a member from moving a document into somebody else\'s profile', async () => {
    await assertFails(updateDoc(doc(db(MEMBER), `${name}/${seeded}`), { profile_id: 'p2' }))
  })
})

describe('firestore.rules: everything else', () => {
  it('denies clients access to the server-only processed_emails ledger', async () => {
    await assertFails(getDoc(doc(db(MEMBER), 'processed_emails/m1')))
    await assertFails(setDoc(doc(db(MEMBER), 'processed_emails/new'), { profile_id: 'p1' }))
  })

  it('denies unknown collections by default', async () => {
    await assertFails(getDoc(doc(db(OWNER), 'secrets/s1')))
    await assertFails(setDoc(doc(db(OWNER), 'secrets/s1'), { a: 1 }))
  })
})
