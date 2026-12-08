import { vi } from 'vitest'
import type { Profile } from '@/types'

export const makeProfile = (over: Partial<Profile> = {}): Profile => ({
  id: 'p1',
  label: 'Family Vault',
  default_currency: 'USD',
  timezone: 'America/Chicago',
  inbound_token: 'family-vault-abc123',
  owner_uid: 'u1',
  members: ['u1'],
  family_members: ['Papa', 'Mama', 'Kids'],
  distance_unit: 'metric',
  created_at: new Date('2025-01-01T00:00:00Z'),
  ...over,
})

/** Mutable stand-in for the value returned by useProfile(); tests mutate it in beforeEach. */
export const profileState: any = {}

export function resetProfileState(over: Record<string, unknown> = {}) {
  const profile = makeProfile()
  Object.keys(profileState).forEach((k) => delete profileState[k])
  Object.assign(profileState, {
    profiles: [profile],
    activeProfile: profile,
    activeProfileId: profile.id,
    setActiveProfileId: vi.fn(),
    createProfile: vi.fn().mockResolvedValue('new-id'),
    activeMember: 'Papa',
    setActiveMember: vi.fn(),
    theme: 'light',
    toggleTheme: vi.fn(),
    updateProfile: vi.fn().mockResolvedValue(undefined),
    deleteProfile: vi.fn().mockResolvedValue(undefined),
    distanceUnit: 'metric',
    loading: false,
    ...over,
  })
  return profileState
}

export const locationState: { location: { lat: number; lng: number } | null; error: string | null; loading: boolean } = {
  location: null,
  error: null,
  loading: false,
}
export const resetLocationState = (loc: { lat: number; lng: number } | null = null) => {
  locationState.location = loc
  locationState.error = null
  locationState.loading = false
}
