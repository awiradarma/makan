import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import * as fs from '../helpers/fakeFirestore'
import { profileState, resetProfileState, makeProfile } from '../helpers/pageState'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, p: string) => ({ path: p }),
  deleteObject: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/firebase', () => ({ db: {}, storage: {} }))
vi.mock('@/contexts/ProfileContext', async () => {
  const { profileState } = await import('../helpers/pageState')
  return { useProfile: () => profileState }
})

import Dashboard from '@/pages/Dashboard'

const DAY = 86_400_000
const NOW = new Date('2025-06-15T12:00:00Z').getTime()
const ts = (daysAgo: number) => fs.Timestamp.fromMillis(NOW - daysAgo * DAY)

function seedOrder(id: string, over: Record<string, unknown> = {}) {
  fs.__seed('orders', id, {
    profile_id: 'p1',
    restaurant_name: `Resto ${id}`,
    order_type: 'Manual',
    status: 'confirmed',
    currency: 'USD',
    total_amount: 10,
    items: [{ name: 'Item', price: 10 }],
    ordered_at: ts(1),
    created_at: ts(1),
    ...over,
  })
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/order/:id" element={<div>ORDER DETAIL PAGE</div>} />
      </Routes>
    </MemoryRouter>
  )

const cards = () => [...document.querySelectorAll('.order-card__restaurant')].map((n) => n.textContent!.trim())

beforeEach(() => {
  fs.__reset()
  resetProfileState()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('Dashboard: order list', () => {
  it('shows an empty state without orders', async () => {
    renderPage()
    expect(await screen.findByText('No orders found')).toBeInTheDocument()
  })

  it('lists only the active profile orders, newest first', async () => {
    seedOrder('old', { ordered_at: ts(20) })
    seedOrder('new', { ordered_at: ts(1) })
    seedOrder('mid', { ordered_at: ts(5) })
    seedOrder('foreign', { profile_id: 'other', ordered_at: ts(0) })
    renderPage()
    await screen.findByText('Resto new')
    expect(cards()).toEqual(['Resto new', 'Resto mid', 'Resto old'])
  })

  it('formats dates relative to today', async () => {
    seedOrder('a', { ordered_at: fs.Timestamp.fromMillis(NOW - 3_600_000) })
    seedOrder('b', { ordered_at: ts(1) })
    seedOrder('c', { ordered_at: ts(3) })
    seedOrder('d', { ordered_at: ts(30) })
    renderPage()
    await screen.findByText('Resto a')
    expect(screen.getByText('Today')).toBeInTheDocument()
    expect(screen.getByText('Yesterday')).toBeInTheDocument()
    expect(screen.getByText('3 days ago')).toBeInTheDocument()
    expect(screen.getByText('May 16')).toBeInTheDocument()
  })

  it('formats USD and IDR amounts', async () => {
    seedOrder('usd', { total_amount: 25.5, items: [{ name: 'Burger', price: 25.5 }] })
    seedOrder('idr', {
      currency: 'IDR',
      total_amount: 150000,
      items: [{ name: 'Nasi', price: 150000 }],
      ordered_at: ts(2),
    })
    renderPage()
    await screen.findByText('Resto usd')
    expect(screen.getAllByText('$25.50').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Rp 150.000').length).toBeGreaterThan(0)
  })

  it('shows order type badges, addresses, review flags and item tags', async () => {
    seedOrder('e', {
      order_type: 'Email',
      status: 'pending_review',
      restaurant_address: '1 Main St',
      items: [{ name: 'Pho', price: 10, tags: ['soup'] }],
    })
    renderPage()
    await screen.findByText('Resto e')
    expect(screen.getByText(/Email/)).toBeInTheDocument()
    expect(screen.getByText(/1 Main St/)).toBeInTheDocument()
    expect(screen.getByText('Needs review')).toBeInTheDocument()
    expect(screen.getByText('soup')).toBeInTheDocument()
  })

  it('previews at most four items and summarises the rest', async () => {
    seedOrder('big', { items: Array.from({ length: 6 }, (_, i) => ({ name: `Dish ${i}`, price: 1 })) })
    renderPage()
    await screen.findByText('Resto big')
    expect(screen.getByText('Dish 3')).toBeInTheDocument()
    expect(screen.queryByText('Dish 4')).toBeNull()
    expect(screen.getByText('+2 more items')).toBeInTheDocument()
  })

  it('navigates to the order detail page when a card is clicked', async () => {
    seedOrder('x')
    renderPage()
    await userEvent.click(await screen.findByText('Resto x'))
    expect(screen.getByText('ORDER DETAIL PAGE')).toBeInTheDocument()
  })

  it('only fetches the 50 most recent orders for the default list', async () => {
    for (let i = 0; i < 55; i++) seedOrder(`n${i}`, { ordered_at: fs.Timestamp.fromMillis(NOW - i * 3_600_000) })
    renderPage()
    await screen.findByText('Resto n0')
    expect(cards()).toHaveLength(50)
  })
})

describe('Dashboard: stats', () => {
  it('counts this week / this month orders and sums the month spend', async () => {
    seedOrder('w1', { ordered_at: ts(1), total_amount: 10 })
    seedOrder('w2', { ordered_at: ts(3), total_amount: 20 })
    seedOrder('m1', { ordered_at: ts(10), total_amount: 30 }) // still June, not this week
    seedOrder('prev', { ordered_at: ts(30), total_amount: 1000 }) // May
    renderPage()
    await screen.findByText('Resto w1')
    const pill = (label: string) => screen.getByText(label).parentElement as HTMLElement
    expect(within(pill('This week')).getByText('2')).toBeInTheDocument()
    expect(within(pill('This month')).getByText('3')).toBeInTheDocument()
    expect(within(pill('Spent')).getByText('$60.00')).toBeInTheDocument()
  })

  it('formats spend in the profile currency', async () => {
    profileState.activeProfile = makeProfile({ default_currency: 'IDR' })
    seedOrder('i', { currency: 'IDR', total_amount: 200000, items: [] })
    renderPage()
    await screen.findByText('Resto i')
    expect(within(screen.getByText('Spent').parentElement as HTMLElement).getByText('Rp 200.000')).toBeInTheDocument()
  })

  it('shows the review pill only when there are pending orders', async () => {
    seedOrder('ok')
    renderPage()
    await screen.findByText('Resto ok')
    expect(screen.queryByText('Review')).toBeNull()
  })

  it('counts pending orders in the review pill', async () => {
    seedOrder('p1o', { status: 'pending_review' })
    seedOrder('p2o', { status: 'pending_review', ordered_at: ts(2) })
    seedOrder('ok', { ordered_at: ts(3) })
    renderPage()
    await screen.findByText('Resto ok')
    expect(within(screen.getByText('Review').parentElement as HTMLElement).getByText('2')).toBeInTheDocument()
  })
})

describe('Dashboard: filtering & search', () => {
  beforeEach(() => {
    seedOrder('pend', { restaurant_name: 'Pending Place', status: 'pending_review', ordered_at: ts(1) })
    seedOrder('sushi', {
      restaurant_name: 'Sushi Zen',
      items: [{ name: 'Salmon Roll', price: 9, tags: ['raw', 'fish'] }],
      ordered_at: ts(2),
    })
    seedOrder('burger', {
      restaurant_name: 'Burger Barn',
      items: [{ name: 'Cheeseburger', price: 9 }],
      ordered_at: ts(3),
    })
  })

  it('"Needs Review" toggles a pending-only server query', async () => {
    renderPage()
    await screen.findByText('Sushi Zen')
    await userEvent.click(screen.getByTitle('Show only orders needing review'))
    await waitFor(() => expect(cards()).toEqual(['Pending Place']))
    expect(screen.getByRole('button', { name: /All Orders/ })).toBeInTheDocument()
    await userEvent.click(screen.getByTitle('Show only orders needing review'))
    await waitFor(() => expect(cards()).toHaveLength(3))
  })

  it('clicking the review stat pill also toggles the filter', async () => {
    renderPage()
    await screen.findByText('Sushi Zen')
    await userEvent.click(screen.getByText('Review'))
    await waitFor(() => expect(cards()).toEqual(['Pending Place']))
  })

  it.each([
    ['restaurant name', 'burger', ['Burger Barn']],
    ['item name', 'salmon', ['Sushi Zen']],
    ['item tag', 'fish', ['Sushi Zen']],
  ])('searches by %s (case-insensitive)', async (_label, query, expected) => {
    renderPage()
    await screen.findByText('Sushi Zen')
    await userEvent.type(screen.getByPlaceholderText(/Search by restaurant/), query.toUpperCase())
    expect(cards()).toEqual(expected)
    expect(screen.getByText('Search Results')).toBeInTheDocument()
  })

  it('shows a hint to use "Search All" when nothing matches locally', async () => {
    renderPage()
    await screen.findByText('Sushi Zen')
    await userEvent.type(screen.getByPlaceholderText(/Search by restaurant/), 'nothing-matches')
    expect(screen.getByText("Try a different search or click 'Search All'")).toBeInTheDocument()
  })

  it('"Search All" finds orders older than the recent window and can go back', async () => {
    for (let i = 0; i < 52; i++) {
      seedOrder(`r${i}`, { restaurant_name: `Recent ${i}`, ordered_at: fs.Timestamp.fromMillis(NOW - i * 60_000) })
    }
    seedOrder('ancient', { restaurant_name: 'Ancient Pho', ordered_at: ts(400) })
    renderPage()
    await screen.findByText('Recent 0')

    await userEvent.type(screen.getByPlaceholderText(/Search by restaurant/), 'ancient')
    expect(screen.queryByText('Ancient Pho')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Search All' }))
    expect(await screen.findByText('Ancient Pho')).toBeInTheDocument()
    expect(screen.getByText('Global Search Results')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Back to Recent' }))
    expect(screen.queryByText('Ancient Pho')).toBeNull()
  })

  it('submits a global search with Enter', async () => {
    seedOrder('ancient', { restaurant_name: 'Ancient Pho', ordered_at: ts(400), items: [] })
    renderPage()
    await screen.findByText('Sushi Zen')
    await userEvent.type(screen.getByPlaceholderText(/Search by restaurant/), 'ancient{Enter}')
    expect(await screen.findByText('Ancient Pho')).toBeInTheDocument()
  })
})

describe('Dashboard: actions', () => {
  it('deletes an order and updates restaurant stats after confirmation', async () => {
    fs.__seed('restaurants', 'p1_doomed diner', {
      profile_id: 'p1',
      name: 'Doomed Diner',
      order_count: 1,
      tags: [],
    })
    seedOrder('del', { restaurant_name: 'Doomed Diner' })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderPage()
    await screen.findByText('Doomed Diner')
    await userEvent.click(screen.getByTitle('Delete order'))
    await waitFor(() => expect(fs.__get('orders', 'del')).toBeUndefined())
    await waitFor(() => expect(screen.queryByText('Doomed Diner')).toBeNull())
    await waitFor(() => expect(fs.__get('restaurants', 'p1_doomed diner')!.order_count).toBe(0))
  })

  it('keeps the order when the confirmation is cancelled', async () => {
    seedOrder('keep', { restaurant_name: 'Safe Spot' })
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    renderPage()
    await screen.findByText('Safe Spot')
    await userEvent.click(screen.getByTitle('Delete order'))
    expect(fs.__get('orders', 'keep')).toBeDefined()
  })

  describe('restaurant preferences from the order card', () => {
    beforeEach(() => {
      fs.__seed('restaurants', 'p1_resto a', {
        profile_id: 'p1',
        name: 'Resto A',
        is_disliked: false,
        tags: [],
        order_count: 1,
      })
      seedOrder('a', { restaurant_name: 'Resto A' })
    })

    it('likes the restaurant as the active member and highlights the button', async () => {
      renderPage()
      const like = (await screen.findAllByText('❤️'))[0]
      await userEvent.click(like)
      await waitFor(() => expect(fs.__get('restaurants', 'p1_resto a')!.faved_by).toEqual(['Papa']))
      await waitFor(() => expect(like).toHaveClass('btn-pref--active'))
    })

    it('does nothing for restaurants that have no restaurant document', async () => {
      seedOrder('b', { restaurant_name: 'Ghost Grill', ordered_at: ts(2) })
      renderPage()
      await screen.findByText('Ghost Grill')
      const likeButtons = await screen.findAllByText('❤️')
      await userEvent.click(likeButtons[1]) // second card = Ghost Grill
      expect(fs.__all('restaurants')).toHaveLength(1)
      expect(fs.__get('restaurants', 'p1_resto a')!.faved_by).toBeUndefined()
    })

    it('ignores preference clicks when no member is selected', async () => {
      profileState.activeMember = null
      renderPage()
      await userEvent.click((await screen.findAllByText('❤️'))[0])
      expect(fs.__get('restaurants', 'p1_resto a')!.faved_by).toBeUndefined()
    })
  })
})

describe('Dashboard: insights', () => {
  const open = async () => {
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Insights' }))
  }

  it('ranks the top restaurants by visit count', async () => {
    fs.__seed('restaurants', 'r1', { profile_id: 'p1', name: 'Few', order_count: 2, tags: [] })
    fs.__seed('restaurants', 'r2', { profile_id: 'p1', name: 'Many', order_count: 9, tags: [] })
    fs.__seed('restaurants', 'r3', { profile_id: 'other', name: 'Foreign', order_count: 99, tags: [] })
    await open()
    await screen.findByText('Many')
    expect(screen.getByText('9 visits')).toBeInTheDocument()
    expect(screen.queryByText('Foreign')).toBeNull()
    const text = document.body.textContent!
    expect(text.indexOf('Many')).toBeLessThan(text.indexOf('Few'))
  })

  it('lists favourite items and omits staples', async () => {
    fs.__seed('food_items', 'f1', { profile_id: 'p1', name: 'Rice', restaurant_name: 'A', order_count: 50, is_staple: true })
    fs.__seed('food_items', 'f2', { profile_id: 'p1', name: 'Rendang', restaurant_name: 'B', order_count: 7 })
    await open()
    expect(await screen.findByText('Rendang')).toBeInTheDocument()
    expect(screen.getByText('7x')).toBeInTheDocument()
    expect(screen.getByText('at B')).toBeInTheDocument()
    expect(screen.queryByText('Rice')).toBeNull()
  })

  it('shows monthly spending history, newest month first', async () => {
    seedOrder('jun', { ordered_at: ts(1), total_amount: 40 })
    seedOrder('jun2', { ordered_at: ts(2), total_amount: 10 })
    seedOrder('may', { ordered_at: ts(30), total_amount: 5 })
    await open()
    const jun = await screen.findByText('Jun 2025')
    expect(within(jun.parentElement as HTMLElement).getByText('$50.00')).toBeInTheDocument()
    const may = screen.getByText('May 2025')
    expect(within(may.parentElement as HTMLElement).getByText('$5.00')).toBeInTheDocument()
    expect(document.body.textContent!.indexOf('Jun 2025')).toBeLessThan(document.body.textContent!.indexOf('May 2025'))
  })
})

describe('Dashboard: multi-currency & preference sync', () => {
  it('does not add up amounts of different currencies into one total', async () => {
    seedOrder('idr', { currency: 'IDR', total_amount: 150000, items: [], ordered_at: ts(1) })
    seedOrder('usd', { currency: 'USD', total_amount: 25, items: [], ordered_at: ts(2) })
    renderPage()
    await screen.findByText('Resto idr')
    expect(screen.queryByText('$150025.00')).toBeNull()
    expect(within(screen.getByText('Spent').parentElement as HTMLElement).getByText('$25.00 · Rp 150.000')).toBeInTheDocument()
  })

  it('enforces like/dislike mutual exclusion in the optimistic UI update', async () => {
    fs.__seed('restaurants', 'p1_resto a', {
      profile_id: 'p1',
      name: 'Resto A',
      is_disliked: false,
      tags: [],
      order_count: 1,
      disliked_by: ['Papa'],
    })
    seedOrder('a', { restaurant_name: 'Resto A' })
    renderPage()
    const dislike = (await screen.findAllByText('💔'))[0]
    await waitFor(() => expect(dislike).toHaveClass('btn-pref--active'))
    await userEvent.click((await screen.findAllByText('❤️'))[0])
    await waitFor(() => expect(fs.__get('restaurants', 'p1_resto a')!.faved_by).toEqual(['Papa']))
    expect(dislike).not.toHaveClass('btn-pref--active')
  })
})
