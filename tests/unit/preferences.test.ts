import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from '../helpers/fakeFirestore'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {} }))

import { toggleRestaurantPreference, toggleGlobalDislike } from '@/lib/preferences'
import type { Restaurant } from '@/types'

const seed = (data: Partial<Restaurant> = {}) => {
  const r = {
    profile_id: 'p1',
    name: 'Sate Khas',
    is_disliked: false,
    tags: [],
    order_count: 1,
    ...data,
  }
  fs.__seed('restaurants', 'r1', r)
  return { id: 'r1', ...r } as Restaurant
}

beforeEach(() => fs.__reset())

describe('toggleRestaurantPreference', () => {
  it('adds the member to faved_by', async () => {
    const r = seed()
    await toggleRestaurantPreference(r, 'Papa', 'faved_by')
    expect(fs.__get('restaurants', 'r1')).toMatchObject({ faved_by: ['Papa'], disliked_by: [] })
  })

  it('removes the member when toggled a second time', async () => {
    const r = seed({ faved_by: ['Papa', 'Mama'] })
    await toggleRestaurantPreference(r, 'Papa', 'faved_by')
    expect(fs.__get('restaurants', 'r1')!.faved_by).toEqual(['Mama'])
  })

  it('moves the member out of disliked_by when faving (mutual exclusion)', async () => {
    const r = seed({ disliked_by: ['Papa', 'Kids'] })
    await toggleRestaurantPreference(r, 'Papa', 'faved_by')
    expect(fs.__get('restaurants', 'r1')).toMatchObject({ faved_by: ['Papa'], disliked_by: ['Kids'] })
  })

  it('moves the member out of faved_by when disliking', async () => {
    const r = seed({ faved_by: ['Papa'] })
    await toggleRestaurantPreference(r, 'Papa', 'disliked_by')
    expect(fs.__get('restaurants', 'r1')).toMatchObject({ faved_by: [], disliked_by: ['Papa'] })
  })

  it('leaves the other list untouched when un-toggling', async () => {
    const r = seed({ faved_by: ['Papa'], disliked_by: ['Mama'] })
    await toggleRestaurantPreference(r, 'Papa', 'faved_by')
    expect(fs.__get('restaurants', 'r1')).toMatchObject({ faved_by: [], disliked_by: ['Mama'] })
  })

  it('does not affect other members', async () => {
    const r = seed({ faved_by: ['Mama'] })
    await toggleRestaurantPreference(r, 'Papa', 'faved_by')
    expect(fs.__get('restaurants', 'r1')!.faved_by).toEqual(['Mama', 'Papa'])
  })

  it('is a no-op when no member is active', async () => {
    const r = seed()
    await toggleRestaurantPreference(r, '', 'faved_by')
    expect(fs.__get('restaurants', 'r1')!.faved_by).toBeUndefined()
  })

  it('rethrows persistence errors (after logging)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const missing = { id: 'ghost', name: 'x' } as Restaurant
    await expect(toggleRestaurantPreference(missing, 'Papa', 'faved_by')).rejects.toThrow()
  })
})

describe('toggleGlobalDislike', () => {
  it('flips is_disliked on and off', async () => {
    seed()
    await toggleGlobalDislike('r1', false)
    expect(fs.__get('restaurants', 'r1')!.is_disliked).toBe(true)
    await toggleGlobalDislike('r1', true)
    expect(fs.__get('restaurants', 'r1')!.is_disliked).toBe(false)
  })

  it('rethrows persistence errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(toggleGlobalDislike('ghost', false)).rejects.toThrow()
  })
})
