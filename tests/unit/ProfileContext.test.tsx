import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import * as fs from '../helpers/fakeFirestore'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, p: string) => ({ path: p }),
  deleteObject: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/firebase', () => ({ db: {}, storage: {} }))

const h = vi.hoisted(() => ({ user: null as null | { uid: string } }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }))

import { ProfileProvider, useProfile } from '@/contexts/ProfileContext'

const wrapper = ({ children }: { children: ReactNode }) => <ProfileProvider>{children}</ProfileProvider>
const setup = () => renderHook(() => useProfile(), { wrapper })

const seedProfile = (id: string, extra: Record<string, unknown> = {}) =>
  fs.__seed('profiles', id, {
    label: id,
    default_currency: 'USD',
    timezone: 'UTC',
    inbound_token: `${id}-tok`,
    owner_uid: 'u1',
    members: ['u1'],
    family_members: ['Papa', 'Mama'],
    created_at: fs.Timestamp.fromDate(new Date('2025-01-01T00:00:00Z')),
    ...extra,
  })

beforeEach(() => {
  fs.__reset()
  h.user = { uid: 'u1' }
  document.documentElement.removeAttribute('data-theme')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('ProfileContext: loading profiles', () => {
  it('yields no profiles and stops loading when signed out', async () => {
    h.user = null
    const { result } = setup()
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.profiles).toEqual([])
    expect(result.current.activeProfile).toBeNull()
  })

  it('only loads profiles the user is a member of', async () => {
    seedProfile('mine')
    seedProfile('theirs', { members: ['u2'], owner_uid: 'u2' })
    const { result } = setup()
    await waitFor(() => expect(result.current.profiles).toHaveLength(1))
    expect(result.current.profiles[0].id).toBe('mine')
  })

  it('auto-selects the first profile and persists the selection', async () => {
    seedProfile('mine')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfileId).toBe('mine'))
    expect(localStorage.getItem('activeProfileId')).toBe('mine')
    expect(result.current.activeProfile?.label).toBe('mine')
  })

  it('keeps a previously stored selection when it is still valid', async () => {
    seedProfile('a')
    seedProfile('b')
    localStorage.setItem('activeProfileId', 'b')
    const { result } = setup()
    await waitFor(() => expect(result.current.profiles).toHaveLength(2))
    expect(result.current.activeProfileId).toBe('b')
  })

  it('replaces a stale stored selection with the first available profile', async () => {
    seedProfile('a')
    localStorage.setItem('activeProfileId', 'deleted-one')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfileId).toBe('a'))
  })

  it('converts created_at timestamps to Dates', async () => {
    seedProfile('a')
    const { result } = setup()
    await waitFor(() => expect(result.current.profiles).toHaveLength(1))
    expect(result.current.profiles[0].created_at).toBeInstanceOf(Date)
  })
})

describe('ProfileContext: default profile bootstrap', () => {
  it('creates a "Family Vault" profile for a brand-new user — exactly once', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.profiles).toHaveLength(1))
    // give any duplicate creation (the historical relaunch bug) a chance to show up
    await new Promise((r) => setTimeout(r, 50))
    const all = fs.__all('profiles')
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      label: 'Family Vault',
      default_currency: 'USD',
      owner_uid: 'u1',
      members: ['u1'],
      family_members: ['Papa', 'Mama', 'Kids'],
      distance_unit: 'metric',
    })
    expect(all[0].inbound_token).toMatch(/^family-vault-[a-z0-9]+$/)
  })

  it('does not create a default profile when the user already has one', async () => {
    seedProfile('existing')
    const { result } = setup()
    await waitFor(() => expect(result.current.profiles).toHaveLength(1))
    expect(fs.__all('profiles')).toHaveLength(1)
  })
})

describe('ProfileContext: family members', () => {
  it('defaults the active member to the first family member', async () => {
    seedProfile('a', { family_members: ['Ibu', 'Bapak'] })
    const { result } = setup()
    await waitFor(() => expect(result.current.activeMember).toBe('Ibu'))
    expect(localStorage.getItem('activeMember')).toBe('Ibu')
  })

  it('keeps a valid stored member', async () => {
    seedProfile('a', { family_members: ['Ibu', 'Bapak'] })
    localStorage.setItem('activeMember', 'Bapak')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfile).not.toBeNull())
    expect(result.current.activeMember).toBe('Bapak')
  })

  it('resets an invalid stored member for the active profile', async () => {
    seedProfile('a', { family_members: ['Ibu'] })
    localStorage.setItem('activeMember', 'Ghost')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeMember).toBe('Ibu'))
  })

  it('falls back to Papa/Mama/Kids when the profile has no family members', async () => {
    seedProfile('a', { family_members: [] })
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfile).not.toBeNull())
    expect(result.current.activeProfile?.family_members).toEqual(['Papa', 'Mama', 'Kids'])
    expect(result.current.profiles[0].family_members).toEqual(['Papa', 'Mama', 'Kids'])
  })

  it('setActiveMember persists and clears the selection', async () => {
    seedProfile('a')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfile).not.toBeNull())
    act(() => result.current.setActiveMember('Mama'))
    expect(localStorage.getItem('activeMember')).toBe('Mama')
    // (the member-validity effect would immediately re-select, so only the storage side is asserted)
  })
})

describe('ProfileContext: theme + units', () => {
  it('defaults to light and applies data-theme to <html>', async () => {
    const { result } = setup()
    expect(result.current.theme).toBe('light')
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'))
  })

  it('toggles theme and persists it', async () => {
    const { result } = setup()
    act(() => result.current.toggleTheme())
    expect(result.current.theme).toBe('dark')
    expect(localStorage.getItem('theme')).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    act(() => result.current.toggleTheme())
    expect(result.current.theme).toBe('light')
  })

  it('restores the stored theme', () => {
    localStorage.setItem('theme', 'dark')
    const { result } = setup()
    expect(result.current.theme).toBe('dark')
  })

  it('exposes the profile distance unit, defaulting to metric', async () => {
    seedProfile('a', { distance_unit: 'us' })
    seedProfile('b')
    localStorage.setItem('activeProfileId', 'a')
    const { result } = setup()
    await waitFor(() => expect(result.current.distanceUnit).toBe('us'))
    act(() => result.current.setActiveProfileId('b'))
    await waitFor(() => expect(result.current.distanceUnit).toBe('metric'))
  })
})

describe('ProfileContext: mutations', () => {
  it('createProfile stores owner/member, a slug token, and selects the new profile', async () => {
    seedProfile('existing')
    const { result } = setup()
    await waitFor(() => expect(result.current.profiles).toHaveLength(1))

    let newId = ''
    await act(async () => {
      newId = await result.current.createProfile('Parents in Bogor!', 'IDR', 'Asia/Jakarta')
    })

    const doc = fs.__get('profiles', newId)!
    expect(doc).toMatchObject({
      label: 'Parents in Bogor!',
      default_currency: 'IDR',
      timezone: 'Asia/Jakarta',
      owner_uid: 'u1',
      members: ['u1'],
    })
    expect(doc.inbound_token).toMatch(/^parents-in-bogor-[a-z0-9]+$/)
    await waitFor(() => expect(result.current.activeProfileId).toBe(newId))
  })

  it('createProfile requires a signed-in user', async () => {
    h.user = null
    const { result } = setup()
    await expect(result.current.createProfile('X', 'USD', 'UTC')).rejects.toThrow('Must be signed in')
  })

  it('updateProfile applies edits but never changes protected fields', async () => {
    seedProfile('a')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfile).not.toBeNull())

    await act(async () => {
      await result.current.updateProfile('a', {
        label: 'Renamed',
        owner_uid: 'attacker',
        inbound_token: 'hijacked',
        id: 'zzz',
      } as any)
    })

    const doc = fs.__get('profiles', 'a')!
    expect(doc.label).toBe('Renamed')
    expect(doc.owner_uid).toBe('u1')
    expect(doc.inbound_token).toBe('a-tok')
  })

  it('updateProfile rethrows failures', async () => {
    seedProfile('a')
    const { result } = setup()
    await expect(result.current.updateProfile('ghost', { label: 'x' })).rejects.toThrow()
  })

  it('deleteProfile cascades child data cleanup, removes the doc, and clears active selection', async () => {
    seedProfile('a')
    seedProfile('b')
    fs.__seed('orders', 'oa', { profile_id: 'a' })
    fs.__seed('restaurants', 'ra', { profile_id: 'a', name: 'A' })
    fs.__seed('food_items', 'fa', { profile_id: 'a', name: 'X' })
    fs.__seed('orders', 'ob', { profile_id: 'b' })
    localStorage.setItem('activeProfileId', 'a')
    const { result } = setup()
    await waitFor(() => expect(result.current.activeProfileId).toBe('a'))

    await act(async () => {
      await result.current.deleteProfile('a')
    })

    expect(fs.__get('profiles', 'a')).toBeUndefined()
    expect(fs.__get('orders', 'oa')).toBeUndefined()
    expect(fs.__get('restaurants', 'ra')).toBeUndefined()
    expect(fs.__get('food_items', 'fa')).toBeUndefined()
    expect(fs.__get('orders', 'ob')).toBeDefined()
    // after deletion the provider re-selects the remaining profile
    await waitFor(() => expect(result.current.activeProfileId).toBe('b'))
  })

  it('useProfile throws outside the provider', () => {
    expect(() => renderHook(() => useProfile())).toThrow(/within ProfileProvider/)
  })
})
