import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from '../helpers/fakeFirestore'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {} }))

import { normalizeItemName, updateFoodItems } from '@/lib/foodItems'
import type { Order } from '@/types'

const P = 'p1'
const rid = (name: string) => `${P}_${name.toLowerCase()}`
const fid = (restaurant: string, slug: string) => `${P}_${rid(restaurant)}_${slug}`

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'o1',
    profile_id: P,
    restaurant_name: 'Warung Bu Ani',
    order_type: 'Manual',
    items: [{ name: 'Nasi Goreng', price: 25000 }],
    total_amount: 25000,
    currency: 'IDR',
    ordered_at: new Date('2025-03-10T12:00:00Z'),
    created_at: new Date('2025-03-10T12:00:00Z'),
    status: 'confirmed',
    ...overrides,
  }
}

beforeEach(() => fs.__reset())

describe('normalizeItemName', () => {
  it('lowercases, trims and replaces non-alphanumerics with underscores', () => {
    expect(normalizeItemName('  Nasi Goreng Spesial! ')).toBe('nasi_goreng_spesial_')
    expect(normalizeItemName('Café Au-Lait')).toBe('caf__au_lait')
  })

  it('is stable for identical names differing only in case/whitespace', () => {
    expect(normalizeItemName('Pad Thai')).toBe(normalizeItemName('  pad thai '))
  })

  it('is lossy for different punctuation (collision characterization)', () => {
    expect(normalizeItemName('A&B')).toBe(normalizeItemName('A B'))
  })

  it('never produces a "/" so it is safe for Firestore ids', () => {
    expect(normalizeItemName('Half/Half Pizza')).not.toContain('/')
  })
})

describe('updateFoodItems', () => {
  it('does nothing for orders that are not confirmed', async () => {
    await updateFoodItems(makeOrder({ status: 'pending_review' }))
    expect(fs.__all('food_items')).toHaveLength(0)
  })

  it('does nothing when the restaurant name is blank', async () => {
    await updateFoodItems(makeOrder({ restaurant_name: '   ' }))
    expect(fs.__all('food_items')).toHaveLength(0)
  })

  it('creates one food item per order item with count 1', async () => {
    await updateFoodItems(
      makeOrder({
        items: [
          { name: 'Nasi Goreng', price: 25000 },
          { name: 'Es Teh', price: 5000 },
        ],
      })
    )
    const all = fs.__all('food_items')
    expect(all).toHaveLength(2)
    const nasi = fs.__get('food_items', fid('Warung Bu Ani', 'nasi_goreng'))!
    expect(nasi).toMatchObject({
      profile_id: P,
      restaurant_id: rid('Warung Bu Ani'),
      restaurant_name: 'Warung Bu Ani',
      name: 'Nasi Goreng',
      order_count: 1,
    })
    expect(nasi.last_ordered_at.toDate().toISOString()).toBe('2025-03-10T12:00:00.000Z')
  })

  it('skips items with blank names', async () => {
    await updateFoodItems(makeOrder({ items: [{ name: '  ', price: 1 }, { name: 'Soto', price: 2 }] }))
    expect(fs.__all('food_items').map((d) => d.name)).toEqual(['Soto'])
  })

  it('increments order_count on subsequent orders and keeps the latest date', async () => {
    await updateFoodItems(makeOrder({ ordered_at: new Date('2025-03-10T12:00:00Z') }))
    await updateFoodItems(makeOrder({ id: 'o2', ordered_at: new Date('2025-04-01T12:00:00Z') }))
    const item = fs.__get('food_items', fid('Warung Bu Ani', 'nasi_goreng'))!
    expect(item.order_count).toBe(2)
    expect(item.last_ordered_at.toDate().toISOString()).toBe('2025-04-01T12:00:00.000Z')
  })

  it('does not move last_ordered_at backwards for older orders', async () => {
    await updateFoodItems(makeOrder({ ordered_at: new Date('2025-04-01T12:00:00Z') }))
    await updateFoodItems(makeOrder({ id: 'o2', ordered_at: new Date('2025-01-01T12:00:00Z') }))
    const item = fs.__get('food_items', fid('Warung Bu Ani', 'nasi_goreng'))!
    expect(item.order_count).toBe(2)
    expect(item.last_ordered_at.toDate().toISOString()).toBe('2025-04-01T12:00:00.000Z')
  })

  it('matches items case/punctuation-insensitively (same food item doc)', async () => {
    await updateFoodItems(makeOrder({ items: [{ name: 'Nasi Goreng', price: 1 }] }))
    await updateFoodItems(makeOrder({ items: [{ name: ' nasi goreng ', price: 1 }] }))
    expect(fs.__all('food_items')).toHaveLength(1)
    expect(fs.__all('food_items')[0].order_count).toBe(2)
  })

  it('treats restaurants case-insensitively', async () => {
    await updateFoodItems(makeOrder({ restaurant_name: 'WARUNG BU ANI' }))
    await updateFoodItems(makeOrder({ restaurant_name: 'warung bu ani' }))
    expect(fs.__all('food_items')).toHaveLength(1)
  })

  it('accepts Firestore Timestamps and ISO strings for ordered_at', async () => {
    await updateFoodItems(makeOrder({ ordered_at: fs.Timestamp.fromDate(new Date('2025-05-05T00:00:00Z')) as any }))
    await updateFoodItems(makeOrder({ items: [{ name: 'Soto', price: 1 }], ordered_at: '2025-05-06T00:00:00Z' as any }))
    expect(fs.__all('food_items')).toHaveLength(2)
  })

  describe('ratings', () => {
    it('stores a global rating but no member rating when no member is active', async () => {
      await updateFoodItems(makeOrder({ items: [{ name: 'Soto', price: 1, rating: 4 }] }))
      const item = fs.__get('food_items', fid('Warung Bu Ani', 'soto'))!
      expect(item.rating).toBe(4)
      expect(item.member_ratings).toBeUndefined()
    })

    it('stores member rating for the active member', async () => {
      await updateFoodItems(makeOrder({ items: [{ name: 'Soto', price: 1, rating: 5 }] }), 'Papa')
      const item = fs.__get('food_items', fid('Warung Bu Ani', 'soto'))!
      expect(item.member_ratings).toEqual({ Papa: 5 })
    })

    it('merges member ratings of different members instead of replacing them', async () => {
      await updateFoodItems(makeOrder({ items: [{ name: 'Soto', price: 1, rating: 5 }] }), 'Papa')
      await updateFoodItems(makeOrder({ id: 'o2', items: [{ name: 'Soto', price: 1, rating: 2 }] }), 'Mama')
      const item = fs.__get('food_items', fid('Warung Bu Ani', 'soto'))!
      expect(item.member_ratings).toEqual({ Papa: 5, Mama: 2 })
      expect(item.rating).toBe(2) // "latest rating wins" for the global field
    })

    it('does not overwrite an existing rating when the new order has none', async () => {
      await updateFoodItems(makeOrder({ items: [{ name: 'Soto', price: 1, rating: 5 }] }), 'Papa')
      await updateFoodItems(makeOrder({ id: 'o2', items: [{ name: 'Soto', price: 1 }] }), 'Papa')
      const item = fs.__get('food_items', fid('Warung Bu Ani', 'soto'))!
      expect(item.rating).toBe(5)
      expect(item.member_ratings).toEqual({ Papa: 5 })
    })
  })

  describe('document id shape (characterization)', () => {
    it('currently embeds the profile id twice', async () => {
      await updateFoodItems(makeOrder())
      const [doc] = fs.__all('food_items')
      expect(doc.id).toBe(`${P}_${P}_warung bu ani_nasi_goreng`)
    })
  })

  it('copies and merges item tags onto the food item', async () => {
    await updateFoodItems(makeOrder({ items: [{ name: 'Rendang', price: 1, tags: ['spicy'] }] }))
    await updateFoodItems(makeOrder({ id: 'o2', items: [{ name: 'Rendang', price: 1, tags: ['beef', 'spicy'] }] }))
    const item = fs.__get('food_items', fid('Warung Bu Ani', 'rendang'))!
    expect(item.tags).toEqual(['spicy', 'beef'])
  })

  describe('known defects (flip to passing once fixed)', () => {
    // Requires a live Firestore migration of existing food_items doc IDs before changing.
    it.fails('stores restaurant_id without the duplicated profile prefix in the doc id', async () => {
      await updateFoodItems(makeOrder())
      const [doc] = fs.__all('food_items')
      expect(doc.id.split(`${P}_`).length - 1).toBe(1)
    })
  })
})
