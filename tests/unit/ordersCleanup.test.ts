import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from '../helpers/fakeFirestore'

const h = vi.hoisted(() => ({ deleteObject: vi.fn(), ref: vi.fn((_s: unknown, p: string) => ({ path: p })) }))

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('firebase/storage', () => ({
  ref: (...a: unknown[]) => h.ref(...(a as [unknown, string])),
  deleteObject: (...a: unknown[]) => h.deleteObject(...a),
}))
vi.mock('@/lib/firebase', () => ({ db: {}, storage: { __storage: true } }))

import { buildRestaurantId } from '@/lib/restaurants'
import { deleteOrderWithCleanup, deleteProfileChildData } from '@/lib/orders'
import type { Order } from '@/types'

const ts = (iso: string) => fs.Timestamp.fromDate(new Date(iso))

beforeEach(() => {
  fs.__reset()
  h.deleteObject.mockReset().mockResolvedValue(undefined)
  h.ref.mockClear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('buildRestaurantId', () => {
  it('lowercases, trims, and prefixes with profileId', () => {
    expect(buildRestaurantId('p1', '  Sate Khas  ')).toBe('p1_sate khas')
  })

  it('replaces "/" with "_" so Firestore does not treat it as a path separator', () => {
    expect(buildRestaurantId('p1', 'Cafe A/B/C')).toBe('p1_cafe a_b_c')
    expect(buildRestaurantId('p1', 'Cafe A/B/C')).not.toContain('/')
  })
})

describe('deleteOrderWithCleanup', () => {
  it('deletes the order, recalculates restaurant stats, and cleans up food items and storage image', async () => {
    const restId = buildRestaurantId('p1', 'Warung A')
    fs.__seed('orders', 'o1', {
      profile_id: 'p1',
      restaurant_name: 'Warung A',
      status: 'confirmed',
      ordered_at: ts('2025-01-10T12:00:00Z'),
      items: [{ name: 'Soto', price: 10 }],
    })
    fs.__seed('orders', 'o2', {
      profile_id: 'p1',
      restaurant_name: 'Warung A',
      status: 'confirmed',
      image_url: 'https://storage.example/receipts/p1/o2.jpg',
      ordered_at: ts('2025-03-15T12:00:00Z'),
      items: [
        { name: 'Soto', price: 10 },
        { name: 'Es Teh', price: 3 },
      ],
    })
    fs.__seed('restaurants', restId, {
      profile_id: 'p1',
      name: 'Warung A',
      order_count: 2,
      last_ordered_at: ts('2025-03-15T12:00:00Z'),
    })
    fs.__seed('food_items', `p1_${restId}_soto`, {
      profile_id: 'p1',
      restaurant_id: restId,
      name: 'Soto',
      order_count: 2,
    })
    fs.__seed('food_items', `p1_${restId}_es_teh`, {
      profile_id: 'p1',
      restaurant_id: restId,
      name: 'Es Teh',
      order_count: 1,
    })

    const target: Order = {
      id: 'o2',
      profile_id: 'p1',
      restaurant_name: 'Warung A',
      order_type: 'Photo',
      image_url: 'https://storage.example/receipts/p1/o2.jpg',
      items: [
        { name: 'Soto', price: 10 },
        { name: 'Es Teh', price: 3 },
      ],
      total_amount: 13,
      currency: 'USD',
      ordered_at: new Date('2025-03-15T12:00:00Z'),
      created_at: new Date('2025-03-15T12:00:00Z'),
      status: 'confirmed',
    }

    await deleteOrderWithCleanup(target)

    expect(fs.__get('orders', 'o2')).toBeUndefined()
    expect(h.deleteObject).toHaveBeenCalledTimes(1)
    const rest = fs.__get('restaurants', restId)!
    expect(rest.order_count).toBe(1)
    expect(rest.last_ordered_at.toDate().toISOString()).toBe('2025-01-10T12:00:00.000Z')
    expect(fs.__get('food_items', `p1_${restId}_soto`)!.order_count).toBe(1)
    expect(fs.__get('food_items', `p1_${restId}_es_teh`)).toBeUndefined()
  })

  it('does not touch food_items when deleting a pending_review order and survives storage failures', async () => {
    const restId = buildRestaurantId('p1', 'Warung A')
    h.deleteObject.mockRejectedValue(new Error('object-not-found'))
    fs.__seed('orders', 'o1', { profile_id: 'p1', restaurant_name: 'Warung A', status: 'pending_review' })
    fs.__seed('restaurants', restId, { profile_id: 'p1', name: 'Warung A', order_count: 1 })
    fs.__seed('food_items', `p1_${restId}_soto`, { profile_id: 'p1', restaurant_id: restId, name: 'Soto', order_count: 3 })

    await deleteOrderWithCleanup({
      id: 'o1',
      profile_id: 'p1',
      restaurant_name: 'Warung A',
      order_type: 'Email',
      image_url: 'https://storage.example/missing.jpg',
      items: [{ name: 'Soto', price: 10 }],
      total_amount: 10,
      currency: 'USD',
      ordered_at: new Date('2025-01-01T00:00:00Z'),
      created_at: new Date('2025-01-01T00:00:00Z'),
      status: 'pending_review',
    })

    expect(fs.__get('orders', 'o1')).toBeUndefined()
    expect(fs.__get('restaurants', restId)!.order_count).toBe(0)
    expect(fs.__get('food_items', `p1_${restId}_soto`)!.order_count).toBe(3)
  })
})

describe('deleteProfileChildData', () => {
  it('deletes all child docs and storage images for the target profile without touching other profiles', async () => {
    fs.__seed('orders', 'o1', { profile_id: 'p1', image_url: 'https://img/1.jpg' })
    fs.__seed('orders', 'o2', { profile_id: 'p2', image_url: 'https://img/2.jpg' })
    fs.__seed('restaurants', 'r1', { profile_id: 'p1', name: 'A' })
    fs.__seed('restaurants', 'r2', { profile_id: 'p2', name: 'B' })
    fs.__seed('food_items', 'f1', { profile_id: 'p1', name: 'X' })
    fs.__seed('food_items', 'f2', { profile_id: 'p2', name: 'Y' })

    await deleteProfileChildData('p1')

    expect(fs.__all('orders').map((d) => d.id)).toEqual(['o2'])
    expect(fs.__all('restaurants').map((d) => d.id)).toEqual(['r2'])
    expect(fs.__all('food_items').map((d) => d.id)).toEqual(['f2'])
    expect(h.deleteObject).toHaveBeenCalledTimes(1)
  })

  it('chunks deletions above Firestore 500-op batch limit', async () => {
    for (let i = 0; i < 520; i++) {
      fs.__seed('orders', `o-${i}`, { profile_id: 'p1' })
    }
    await deleteProfileChildData('p1')
    expect(fs.__all('orders')).toHaveLength(0)
  })
})
