import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import * as fs from '../helpers/fakeFirestore'
import { profileState, resetProfileState } from '../helpers/pageState'

const h = vi.hoisted(() => ({ geocode: null as any, toast: { success: null as any, error: null as any } }))

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {} }))
vi.mock('@/contexts/ProfileContext', async () => {
  const { profileState } = await import('../helpers/pageState')
  return { useProfile: () => profileState }
})
vi.mock('@/lib/geocoding', () => ({ geocodeAddress: (...a: unknown[]) => h.geocode(...a) }))
vi.mock('react-hot-toast', () => ({
  toast: {
    success: (...a: unknown[]) => h.toast.success(...a),
    error: (...a: unknown[]) => h.toast.error(...a),
  },
}))

import OrderDetail from '@/pages/OrderDetail'

const ts = (iso: string) => fs.Timestamp.fromDate(new Date(iso))

function seedOrder(over: Record<string, unknown> = {}) {
  fs.__seed('orders', 'o1', {
    profile_id: 'p1',
    restaurant_name: 'Warung Bu Ani',
    restaurant_address: '1 Old St',
    order_type: 'Email',
    status: 'pending_review',
    currency: 'IDR',
    total_amount: 30000,
    items: [
      { name: 'Nasi Goreng', price: 25000, tags: ['spicy'] },
      { name: 'Es Teh', price: 5000 },
    ],
    ordered_at: ts('2025-03-10T12:00:00Z'),
    created_at: ts('2025-03-10T12:00:00Z'),
    ...over,
  })
}
function seedRestaurant(name: string, over: Record<string, unknown> = {}) {
  fs.__seed('restaurants', `p1_${name.toLowerCase()}`, {
    profile_id: 'p1',
    name,
    address: '1 Old St',
    lat: 1,
    lng: 2,
    tags: [],
    is_disliked: false,
    order_count: 3,
    last_ordered_at: ts('2025-03-10T12:00:00Z'),
    ...over,
  })
}

const renderPage = (id = 'o1') =>
  render(
    <MemoryRouter initialEntries={[`/order/${id}`]}>
      <Routes>
        <Route path="/" element={<div>HOME PAGE</div>} />
        <Route path="/order/:id" element={<OrderDetail />} />
      </Routes>
    </MemoryRouter>
  )
const loaded = () => screen.findByDisplayValue('Warung Bu Ani')
const dateInput = () => document.querySelector('input[type="date"]') as HTMLInputElement

beforeEach(() => {
  fs.__reset()
  resetProfileState()
  h.geocode = vi.fn().mockResolvedValue(null)
  h.toast.success = vi.fn()
  h.toast.error = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('OrderDetail: loading', () => {
  it('populates the form from the stored order', async () => {
    seedOrder()
    renderPage()
    await loaded()
    expect(screen.getByDisplayValue('1 Old St')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Nasi Goreng')).toBeInTheDocument()
    expect(screen.getByDisplayValue('25000')).toBeInTheDocument()
    expect(screen.getByDisplayValue('30000')).toBeInTheDocument()
    expect(dateInput().value).toBe('2025-03-10')
    expect(screen.getByText('Rp')).toBeInTheDocument()
  })

  it('flags pending orders and offers confirmation', async () => {
    seedOrder()
    renderPage()
    await loaded()
    expect(screen.getByText('Needs review')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm Review & Save' })).toBeInTheDocument()
  })

  it('offers plain saving for confirmed orders', async () => {
    seedOrder({ status: 'confirmed' })
    renderPage()
    await loaded()
    expect(screen.queryByText('Needs review')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument()
  })

  it('shows the receipt image when there is one', async () => {
    seedOrder({ image_url: 'https://img.example/r.jpg' })
    renderPage()
    await loaded()
    expect(screen.getByAltText('Receipt')).toHaveAttribute('src', 'https://img.example/r.jpg')
  })

  it('redirects home with an error when the order does not exist', async () => {
    renderPage('missing')
    expect(await screen.findByText('HOME PAGE')).toBeInTheDocument()
    expect(h.toast.error).toHaveBeenCalledWith('Order not found')
  })

  it('reports load failures', async () => {
    seedOrder()
    fs.__failNext('getDoc')
    renderPage()
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Failed to load order'))
  })

  it('"Back to Dashboard" navigates home', async () => {
    seedOrder()
    renderPage()
    await loaded()
    await userEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }))
    expect(screen.getByText('HOME PAGE')).toBeInTheDocument()
  })

  describe('restaurant tags prefill', () => {
    it('uses the restaurant tags when present', async () => {
      seedOrder()
      seedRestaurant('Warung Bu Ani', { tags: ['indonesian'] })
      renderPage()
      await loaded()
      expect(await screen.findByText('#indonesian')).toBeInTheDocument()
    })

    it('falls back to the union of item tags when the restaurant has none', async () => {
      seedOrder()
      seedRestaurant('Warung Bu Ani', { tags: [] })
      renderPage()
      await loaded()
      // appears on the restaurant tags input and on the item
      expect((await screen.findAllByText('#spicy')).length).toBeGreaterThanOrEqual(2)
    })

    it('falls back to item tags for restaurants without a restaurant document', async () => {
      seedOrder()
      renderPage()
      await loaded()
      expect((await screen.findAllByText('#spicy')).length).toBeGreaterThanOrEqual(2)
    })
  })
})

describe('OrderDetail: editing', () => {
  it('lets the user rate items 1–5', async () => {
    seedOrder({ status: 'confirmed' })
    renderPage()
    await loaded()
    await userEvent.click(screen.getAllByText('🤩')[0])
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(fs.__get('orders', 'o1')!.items[0].rating).toBe(5))
  })

  it('recalculates the total from the item prices', async () => {
    seedOrder({ status: 'confirmed', total_amount: 99999 })
    renderPage()
    await loaded()
    await userEvent.click(screen.getByTitle('Recalculate from items'))
    expect(screen.getByDisplayValue('30000')).toBeInTheDocument()
  })

  it('treats unparsable prices as 0', async () => {
    seedOrder({ status: 'confirmed' })
    renderPage()
    await loaded()
    const price = screen.getByDisplayValue('25000')
    await userEvent.clear(price)
    await userEvent.click(screen.getByTitle('Recalculate from items'))
    // the remaining item (5000) and the recalculated total
    expect(screen.getAllByDisplayValue('5000')).toHaveLength(2)
  })
})

describe('OrderDetail: saving', () => {
  it('persists edits to a confirmed order without leaving the page', async () => {
    seedOrder({ status: 'confirmed' })
    seedRestaurant('Warung Bu Ani')
    renderPage()
    const name = await loaded()
    await userEvent.clear(name)
    await userEvent.type(name, 'Warung Bu Ani')
    const total = screen.getByDisplayValue('30000')
    await userEvent.clear(total)
    await userEvent.type(total, '31000')
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Order updated'))
    expect(fs.__get('orders', 'o1')).toMatchObject({ total_amount: 31000, status: 'confirmed' })
    expect(screen.queryByText('HOME PAGE')).toBeNull()
  })

  it('confirming a review marks the order confirmed, updates food stats and returns home', async () => {
    seedOrder()
    renderPage()
    await loaded()
    await userEvent.click(screen.getAllByText('😋')[0]) // rate first item 4
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Review & Save' }))

    expect(await screen.findByText('HOME PAGE')).toBeInTheDocument()
    expect(fs.__get('orders', 'o1')!.status).toBe('confirmed')
    expect(h.toast.success).toHaveBeenCalledWith('Order reviewed and confirmed!')

    const foods = fs.__all('food_items')
    expect(foods.map((f) => f.name).sort()).toEqual(['Es Teh', 'Nasi Goreng'])
    const nasi = foods.find((f) => f.name === 'Nasi Goreng')!
    expect(nasi).toMatchObject({ order_count: 1, rating: 4, member_ratings: { Papa: 4 }, profile_id: 'p1' })
  })

  it('keeps the order pending (no food stats) when only saved through confirmation failure', async () => {
    seedOrder()
    renderPage()
    await loaded()
    fs.__failNext('updateDoc')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Review & Save' }))
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Failed to save changes'))
    expect(fs.__get('orders', 'o1')!.status).toBe('pending_review')
    expect(fs.__all('food_items')).toHaveLength(0)
    expect(screen.queryByText('HOME PAGE')).toBeNull()
  })

  it('upserts the restaurant (tags/address) when saving', async () => {
    seedOrder({ status: 'confirmed' })
    renderPage()
    await loaded()
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
    expect(fs.__get('restaurants', 'p1_warung bu ani')).toMatchObject({
      name: 'Warung Bu Ani',
      address: '1 Old St',
      profile_id: 'p1',
      order_count: 1,
    })
  })

  it('only advances the restaurant last_ordered_at for newer orders', async () => {
    seedOrder({ status: 'confirmed', ordered_at: ts('2025-01-05T12:00:00Z') })
    seedRestaurant('Warung Bu Ani', { last_ordered_at: ts('2025-03-10T12:00:00Z') })
    renderPage()
    await loaded()
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
    expect(fs.__get('restaurants', 'p1_warung bu ani')!.last_ordered_at.toDate().toISOString()).toBe(
      '2025-03-10T12:00:00.000Z'
    )
  })

  describe('renaming the restaurant', () => {
    it('moves one visit from the old restaurant to a newly created one', async () => {
      seedOrder({ status: 'confirmed' })
      seedRestaurant('Warung Bu Ani', { order_count: 3 })
      renderPage()
      const name = await loaded()
      await userEvent.clear(name)
      await userEvent.type(name, 'New Name')
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalled())

      expect(fs.__get('restaurants', 'p1_warung bu ani')!.order_count).toBe(2)
      expect(fs.__get('restaurants', 'p1_new name')).toMatchObject({ name: 'New Name', order_count: 1, profile_id: 'p1' })
      expect(fs.__get('orders', 'o1')!.restaurant_name).toBe('New Name')
    })

    it('adds the visit to an existing target restaurant', async () => {
      seedOrder({ status: 'confirmed' })
      seedRestaurant('Warung Bu Ani', { order_count: 3 })
      seedRestaurant('New Name', { order_count: 7 })
      renderPage()
      const name = await loaded()
      await userEvent.clear(name)
      await userEvent.type(name, 'New Name')
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
      expect(fs.__get('restaurants', 'p1_new name')!.order_count).toBe(8)
      expect(fs.__get('restaurants', 'p1_warung bu ani')!.order_count).toBe(2)
    })

    it('never takes the old restaurant count below zero', async () => {
      seedOrder({ status: 'confirmed' })
      seedRestaurant('Warung Bu Ani', { order_count: 0 })
      renderPage()
      const name = await loaded()
      await userEvent.clear(name)
      await userEvent.type(name, 'New Name')
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
      expect(fs.__get('restaurants', 'p1_warung bu ani')!.order_count).toBe(0)
    })
  })

  describe('geocoding', () => {
    it('geocodes a changed address and stores coordinates', async () => {
      h.geocode.mockResolvedValue({ lat: 5, lng: 6 })
      seedOrder({ status: 'confirmed' })
      seedRestaurant('Warung Bu Ani')
      renderPage()
      await loaded()
      const addr = screen.getByDisplayValue('1 Old St')
      await userEvent.clear(addr)
      await userEvent.type(addr, '2 New Ave')
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
      expect(h.geocode).toHaveBeenCalledWith('2 New Ave')
      expect(fs.__get('restaurants', 'p1_warung bu ani')).toMatchObject({ address: '2 New Ave', lat: 5, lng: 6 })
    })

    it('does not geocode an unchanged address that already has coordinates', async () => {
      seedOrder({ status: 'confirmed' })
      seedRestaurant('Warung Bu Ani')
      renderPage()
      await loaded()
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
      expect(h.geocode).not.toHaveBeenCalled()
    })
  })

  describe('known defects (flip to passing once fixed)', () => {
    it.fails('propagates item/rating edits on an already confirmed order to food items', async () => {
      seedOrder({ status: 'confirmed', items: [{ name: 'Nasi Goreng', price: 25000 }], total_amount: 25000 })
      seedRestaurant('Warung Bu Ani')
      fs.__seed('food_items', 'p1_p1_warung bu ani_nasi_goreng', {
        profile_id: 'p1',
        restaurant_id: 'p1_warung bu ani',
        restaurant_name: 'Warung Bu Ani',
        name: 'Nasi Goreng',
        order_count: 1,
      })
      renderPage()
      await loaded()
      await userEvent.click(screen.getAllByText('🤩')[0])
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Order updated'))
      expect(fs.__get('food_items', 'p1_p1_warung bu ani_nasi_goreng')!.rating).toBe(5)
    })

    it.fails('shows the order date in the local calendar day (UTC shift in the evening)', async () => {
      // 20:00 on Mar 10 in America/Chicago (CDT, UTC-5) == 01:00Z on Mar 11
      seedOrder({ ordered_at: ts('2025-03-11T01:00:00Z') })
      renderPage()
      await loaded()
      expect(dateInput().value).toBe('2025-03-10')
    })
  })

  it('wires the active member into the rating attribution', async () => {
    profileState.activeMember = 'Mama'
    seedOrder()
    renderPage()
    await loaded()
    await userEvent.click(screen.getAllByText('🤢')[0])
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Review & Save' }))
    await screen.findByText('HOME PAGE')
    const nasi = fs.__all('food_items').find((f) => f.name === 'Nasi Goreng')!
    expect(nasi.member_ratings).toEqual({ Mama: 1 })
  })
})
