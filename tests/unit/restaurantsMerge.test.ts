import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from '../helpers/fakeFirestore'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {} }))

import { mergeRestaurants } from '@/lib/restaurants'

const P = 'p1'
const ts = (iso: string) => fs.Timestamp.fromDate(new Date(iso))
const rid = (n: string) => `${P}_${n.toLowerCase()}`

function seedRestaurant(name: string, extra: Record<string, unknown> = {}) {
  fs.__seed('restaurants', rid(name), {
    profile_id: P,
    name,
    is_disliked: false,
    tags: [],
    order_count: 1,
    last_ordered_at: ts('2025-01-01T00:00:00Z'),
    ...extra,
  })
}
function seedItem(restaurant: string, name: string, slug: string, extra: Record<string, unknown> = {}) {
  fs.__seed('food_items', `${P}_${rid(restaurant)}_${slug}`, {
    profile_id: P,
    restaurant_id: rid(restaurant),
    restaurant_name: restaurant,
    name,
    order_count: 1,
    last_ordered_at: ts('2025-01-01T00:00:00Z'),
    tags: [],
    ...extra,
  })
}

beforeEach(() => fs.__reset())

describe('mergeRestaurants', () => {
  it('throws when either restaurant is missing and changes nothing', async () => {
    seedRestaurant('Target')
    await expect(mergeRestaurants(P, rid('Target'), rid('Ghost'))).rejects.toThrow(/do not exist/)
    await expect(mergeRestaurants(P, rid('Ghost'), rid('Target'))).rejects.toThrow(/do not exist/)
    expect(fs.__all('restaurants')).toHaveLength(1)
  })

  it('deletes the source restaurant and keeps the target', async () => {
    seedRestaurant('Target')
    seedRestaurant('Source')
    await mergeRestaurants(P, rid('Target'), rid('Source'))
    expect(fs.__get('restaurants', rid('Source'))).toBeUndefined()
    expect(fs.__get('restaurants', rid('Target'))).toBeDefined()
  })

  it('renames source orders to the target restaurant name (only for this profile)', async () => {
    seedRestaurant('Target')
    seedRestaurant('Source')
    fs.__seed('orders', 'o1', { profile_id: P, restaurant_name: 'Source' })
    fs.__seed('orders', 'o2', { profile_id: P, restaurant_name: 'Source' })
    fs.__seed('orders', 'o3', { profile_id: P, restaurant_name: 'Other' })
    fs.__seed('orders', 'o4', { profile_id: 'someone-else', restaurant_name: 'Source' })
    await mergeRestaurants(P, rid('Target'), rid('Source'))
    expect(fs.__get('orders', 'o1')!.restaurant_name).toBe('Target')
    expect(fs.__get('orders', 'o2')!.restaurant_name).toBe('Target')
    expect(fs.__get('orders', 'o3')!.restaurant_name).toBe('Other')
    expect(fs.__get('orders', 'o4')!.restaurant_name).toBe('Source')
  })

  it('sums order_count and keeps the most recent last_ordered_at', async () => {
    seedRestaurant('Target', { order_count: 3, last_ordered_at: ts('2025-02-01T00:00:00Z') })
    seedRestaurant('Source', { order_count: 2, last_ordered_at: ts('2025-06-01T00:00:00Z') })
    await mergeRestaurants(P, rid('Target'), rid('Source'))
    const t = fs.__get('restaurants', rid('Target'))!
    expect(t.order_count).toBe(5)
    expect(t.last_ordered_at.toDate().toISOString()).toBe('2025-06-01T00:00:00.000Z')
  })

  it('keeps the target date when it is newer than the source date', async () => {
    seedRestaurant('Target', { last_ordered_at: ts('2025-09-01T00:00:00Z') })
    seedRestaurant('Source', { last_ordered_at: ts('2025-03-01T00:00:00Z') })
    await mergeRestaurants(P, rid('Target'), rid('Source'))
    expect(fs.__get('restaurants', rid('Target'))!.last_ordered_at.toDate().toISOString()).toBe(
      '2025-09-01T00:00:00.000Z'
    )
  })

  it('unions tags, faved_by and disliked_by without duplicates', async () => {
    seedRestaurant('Target', { tags: ['thai', 'spicy'], faved_by: ['Papa'], disliked_by: ['Kids'] })
    seedRestaurant('Source', { tags: ['spicy', 'cheap'], faved_by: ['Papa', 'Mama'], disliked_by: [] })
    await mergeRestaurants(P, rid('Target'), rid('Source'))
    const t = fs.__get('restaurants', rid('Target'))!
    expect([...t.tags].sort()).toEqual(['cheap', 'spicy', 'thai'])
    expect([...t.faved_by].sort()).toEqual(['Mama', 'Papa'])
    expect(t.disliked_by).toEqual(['Kids'])
  })

  describe('food items', () => {
    it('moves non-overlapping source items under the target restaurant', async () => {
      seedRestaurant('Target')
      seedRestaurant('Source')
      seedItem('Source', 'Soto', 'soto', { order_count: 4, tags: ['soup'] })
      await mergeRestaurants(P, rid('Target'), rid('Source'))
      expect(fs.__get('food_items', `${P}_${rid('Source')}_soto`)).toBeUndefined()
      const moved = fs.__get('food_items', `${P}_${rid('Target')}_soto`)!
      expect(moved).toMatchObject({
        restaurant_id: rid('Target'),
        restaurant_name: 'Target',
        name: 'Soto',
        order_count: 4,
        tags: ['soup'],
      })
    })

    it('consolidates overlapping items: sums counts, unions tags, latest date', async () => {
      seedRestaurant('Target')
      seedRestaurant('Source')
      seedItem('Target', 'Soto', 'soto', {
        order_count: 2,
        tags: ['soup'],
        last_ordered_at: ts('2025-02-01T00:00:00Z'),
      })
      seedItem('Source', 'Soto', 'soto', {
        order_count: 3,
        tags: ['hot'],
        last_ordered_at: ts('2025-05-01T00:00:00Z'),
      })
      await mergeRestaurants(P, rid('Target'), rid('Source'))
      expect(fs.__all('food_items')).toHaveLength(1)
      const merged = fs.__get('food_items', `${P}_${rid('Target')}_soto`)!
      expect(merged.order_count).toBe(5)
      expect([...merged.tags].sort()).toEqual(['hot', 'soup'])
      expect(merged.last_ordered_at.toDate().toISOString()).toBe('2025-05-01T00:00:00.000Z')
    })

    it('merges member ratings (target wins on conflicts) and recomputes the average', async () => {
      seedRestaurant('Target')
      seedRestaurant('Source')
      seedItem('Target', 'Soto', 'soto', { member_ratings: { Papa: 5 }, rating: 5 })
      seedItem('Source', 'Soto', 'soto', { member_ratings: { Papa: 1, Mama: 2 }, rating: 1 })
      await mergeRestaurants(P, rid('Target'), rid('Source'))
      const merged = fs.__get('food_items', `${P}_${rid('Target')}_soto`)!
      expect(merged.member_ratings).toEqual({ Papa: 5, Mama: 2 })
      expect(merged.rating).toBe(4) // round((5 + 2) / 2)
    })

    it('removes the global rating when there are no member ratings to average', async () => {
      seedRestaurant('Target')
      seedRestaurant('Source')
      seedItem('Target', 'Soto', 'soto', { rating: 3 })
      seedItem('Source', 'Soto', 'soto')
      await mergeRestaurants(P, rid('Target'), rid('Source'))
      expect(fs.__get('food_items', `${P}_${rid('Target')}_soto`)!.rating).toBeUndefined()
    })

    it('does not touch items of unrelated restaurants', async () => {
      seedRestaurant('Target')
      seedRestaurant('Source')
      seedRestaurant('Bystander')
      seedItem('Bystander', 'Bakso', 'bakso')
      await mergeRestaurants(P, rid('Target'), rid('Source'))
      expect(fs.__get('food_items', `${P}_${rid('Bystander')}_bakso`)).toBeDefined()
    })
  })

  describe('known defects (flip to passing once fixed)', () => {
    it.fails('handles more than 500 affected documents (needs chunked batches)', async () => {
      seedRestaurant('Target')
      seedRestaurant('Source')
      for (let i = 0; i < 520; i++) {
        fs.__seed('orders', `bulk-${i}`, { profile_id: P, restaurant_name: 'Source' })
      }
      await mergeRestaurants(P, rid('Target'), rid('Source'))
      expect(fs.__get('orders', 'bulk-519')!.restaurant_name).toBe('Target')
    })
  })
})
