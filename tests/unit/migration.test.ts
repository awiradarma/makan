import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from '../helpers/fakeFirestore'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {} }))

const geocodeAddress = vi.fn()
const sleep = vi.fn(async () => {})
vi.mock('@/lib/geocoding', () => ({
  geocodeAddress: (...a: unknown[]) => geocodeAddress(...a),
  sleep: (...a: unknown[]) => sleep(...(a as [])),
}))

import {
  migrateExistingOrdersToFoodItems,
  syncRestaurantDates,
  geocodeExistingRestaurants,
} from '@/lib/migration'

const P = 'p1'
const ts = (iso: string) => fs.Timestamp.fromDate(new Date(iso))
const rid = (n: string) => `${P}_${n.toLowerCase()}`

function seedOrder(id: string, data: Record<string, unknown>) {
  fs.__seed('orders', id, {
    profile_id: P,
    restaurant_name: 'Warung A',
    status: 'confirmed',
    items: [],
    ordered_at: ts('2025-01-01T00:00:00Z'),
    ...data,
  })
}

beforeEach(() => {
  fs.__reset()
  geocodeAddress.mockReset()
  sleep.mockClear()
})

describe('migrateExistingOrdersToFoodItems', () => {
  it('aggregates counts per restaurant+item across confirmed orders only', async () => {
    seedOrder('o1', { items: [{ name: 'Soto', price: 1 }], ordered_at: ts('2025-01-01T00:00:00Z') })
    seedOrder('o2', { items: [{ name: 'soto', price: 1 }], ordered_at: ts('2025-03-01T00:00:00Z') })
    seedOrder('o3', { status: 'pending_review', items: [{ name: 'Soto', price: 1 }] })
    seedOrder('o4', { profile_id: 'other', items: [{ name: 'Soto', price: 1 }] })

    const count = await migrateExistingOrdersToFoodItems(P)

    expect(count).toBe(1)
    const items = fs.__all('food_items')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ profile_id: P, restaurant_id: rid('Warung A'), order_count: 2 })
    expect(items[0].last_ordered_at.toDate().toISOString()).toBe('2025-03-01T00:00:00.000Z')
  })

  it('takes the rating from the most recent order that has one', async () => {
    seedOrder('o1', { items: [{ name: 'Soto', price: 1, rating: 2 }], ordered_at: ts('2025-01-01T00:00:00Z') })
    seedOrder('o2', { items: [{ name: 'Soto', price: 1, rating: 5 }], ordered_at: ts('2025-02-01T00:00:00Z') })
    await migrateExistingOrdersToFoodItems(P)
    expect(fs.__all('food_items')[0].rating).toBe(5)
  })

  it('skips orders without restaurant name, items array, or profile id', async () => {
    seedOrder('o1', { restaurant_name: '  ', items: [{ name: 'Soto', price: 1 }] })
    seedOrder('o2', { items: undefined })
    seedOrder('o3', { items: [{ name: ' ', price: 1 }] })
    expect(await migrateExistingOrdersToFoodItems(P)).toBe(0)
    expect(fs.__all('food_items')).toHaveLength(0)
  })

  it('copes with missing or invalid ordered_at (falls back to epoch)', async () => {
    seedOrder('o1', { ordered_at: undefined, items: [{ name: 'Soto', price: 1 }] })
    seedOrder('o2', { ordered_at: 'not-a-date', items: [{ name: 'Bakso', price: 1 }] })
    expect(await migrateExistingOrdersToFoodItems(P)).toBe(2)
    for (const item of fs.__all('food_items')) {
      expect(item.last_ordered_at.toDate().getTime()).toBe(0)
    }
  })

  it('writes in chunks so it can exceed the 500-op batch limit', async () => {
    const items = Array.from({ length: 450 }, (_, i) => ({ name: `Item ${i}`, price: 1 }))
    seedOrder('big', { items })
    expect(await migrateExistingOrdersToFoodItems(P)).toBe(450)
    expect(fs.__all('food_items')).toHaveLength(450)
  })

  it('is idempotent in terms of document set (merge writes)', async () => {
    seedOrder('o1', { items: [{ name: 'Soto', price: 1 }] })
    await migrateExistingOrdersToFoodItems(P)
    await migrateExistingOrdersToFoodItems(P)
    expect(fs.__all('food_items')).toHaveLength(1)
    expect(fs.__all('food_items')[0].order_count).toBe(1)
  })
})

describe('syncRestaurantDates', () => {
  it('rebuilds order_count and last_ordered_at from confirmed orders', async () => {
    seedOrder('o1', { restaurant_name: 'Warung A', ordered_at: ts('2025-01-01T00:00:00Z') })
    seedOrder('o2', { restaurant_name: 'warung a ', ordered_at: ts('2025-04-01T00:00:00Z') })
    seedOrder('o3', { restaurant_name: 'Warung B', ordered_at: ts('2025-02-01T00:00:00Z') })
    seedOrder('o4', { restaurant_name: 'Warung A', status: 'pending_review' })
    fs.__seed('restaurants', rid('Warung A'), { name: 'Warung A', order_count: 99 })

    const n = await syncRestaurantDates(P)

    expect(n).toBe(2)
    const a = fs.__get('restaurants', rid('Warung A'))!
    expect(a.order_count).toBe(2)
    expect(a.last_ordered_at.toDate().toISOString()).toBe('2025-04-01T00:00:00.000Z')
    expect(a.profile_id).toBe(P)
    expect(fs.__get('restaurants', rid('Warung B'))!.order_count).toBe(1)
  })

  it('uses aggregated item tags only when the restaurant has none', async () => {
    seedOrder('o1', { restaurant_name: 'Warung A', items: [{ name: 'Soto', price: 1, tags: ['soup'] }] })
    seedOrder('o2', { restaurant_name: 'Warung B', items: [{ name: 'Mie', price: 1, tags: ['noodles'] }] })
    fs.__seed('restaurants', rid('Warung A'), { name: 'Warung A', tags: [] })
    fs.__seed('restaurants', rid('Warung B'), { name: 'Warung B', tags: ['curated'] })
    await syncRestaurantDates(P)
    expect(fs.__get('restaurants', rid('Warung A'))!.tags).toEqual(['soup'])
    expect(fs.__get('restaurants', rid('Warung B'))!.tags).toEqual(['curated'])
  })

  it('ignores orders with no restaurant name or no date', async () => {
    seedOrder('o1', { restaurant_name: '' })
    seedOrder('o2', { ordered_at: undefined })
    expect(await syncRestaurantDates(P)).toBe(0)
  })

  it('returns 0 when there is nothing to sync', async () => {
    expect(await syncRestaurantDates(P)).toBe(0)
  })

  describe('known defects (flip to passing once fixed)', () => {
    it.fails('supports more than 500 restaurants (single unchunked batch today)', async () => {
      for (let i = 0; i < 520; i++) seedOrder(`o${i}`, { restaurant_name: `Resto ${i}` })
      expect(await syncRestaurantDates(P)).toBe(520)
    })
  })
})

describe('geocodeExistingRestaurants', () => {
  const seedRest = (id: string, data: Record<string, unknown>) =>
    fs.__seed('restaurants', id, { profile_id: P, name: id, ...data })

  it('geocodes only restaurants that have an address but no coordinates', async () => {
    seedRest('needs', { address: '1 Main St' })
    seedRest('has-coords', { address: '2 Main St', lat: 1, lng: 2 })
    seedRest('no-address', {})
    seedRest('other-profile', { address: '3 Main St', profile_id: 'other' })
    geocodeAddress.mockResolvedValue({ lat: 10, lng: 20 })

    const result = await geocodeExistingRestaurants(P)

    expect(result).toEqual({ successCount: 1, attemptCount: 1 })
    expect(geocodeAddress).toHaveBeenCalledTimes(1)
    expect(geocodeAddress).toHaveBeenCalledWith('1 Main St')
    expect(fs.__get('restaurants', 'needs')).toMatchObject({ lat: 10, lng: 20 })
    expect(fs.__get('restaurants', 'has-coords')).toMatchObject({ lat: 1, lng: 2 })
  })

  it('counts attempts and successes separately and throttles each attempt', async () => {
    seedRest('a', { address: 'A' })
    seedRest('b', { address: 'B' })
    geocodeAddress.mockResolvedValueOnce({ lat: 1, lng: 1 }).mockResolvedValueOnce(null)

    const result = await geocodeExistingRestaurants(P)

    expect(result).toEqual({ successCount: 1, attemptCount: 2 })
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(1000)
  })
})
