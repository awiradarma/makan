import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Component, type ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import * as fs from '../helpers/fakeFirestore'
import { profileState, resetProfileState, locationState, resetLocationState } from '../helpers/pageState'

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {} }))
vi.mock('@/contexts/ProfileContext', async () => {
  const { profileState } = await import('../helpers/pageState')
  return { useProfile: () => profileState }
})
vi.mock('@/contexts/LocationContext', async () => {
  const { locationState } = await import('../helpers/pageState')
  return { useLocation: () => locationState }
})

import Rotation from '@/pages/Rotation'

const DAY = 86_400_000
const NOW = new Date('2025-06-15T12:00:00Z').getTime()
const ts = (daysAgo: number) => fs.Timestamp.fromMillis(NOW - daysAgo * DAY)

function seed(id: string, over: Record<string, unknown> = {}) {
  fs.__seed('restaurants', id, {
    profile_id: 'p1',
    name: id,
    is_disliked: false,
    tags: [],
    order_count: 1,
    last_ordered_at: ts(10),
    ...over,
  })
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <div>BOUNDARY_CAUGHT_ERROR</div> : this.props.children
  }
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/rotation']}>
      <Boundary>
        <Routes>
          <Route path="/rotation" element={<Rotation />} />
          <Route path="/tradition" element={<div>TRADITION PAGE</div>} />
        </Routes>
      </Boundary>
    </MemoryRouter>
  )

const names = () => [...document.querySelectorAll('.rotation-card__name')].map((n) => n.textContent!.trim())

beforeEach(() => {
  fs.__reset()
  resetProfileState()
  resetLocationState()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('Rotation page', () => {
  it('shows an empty state when there are no restaurants', async () => {
    renderPage()
    expect(await screen.findByText('No restaurants yet')).toBeInTheDocument()
  })

  it('shows nothing (and stops loading) without an active profile', async () => {
    profileState.activeProfile = null
    renderPage()
    expect(await screen.findByText('No restaurants yet')).toBeInTheDocument()
  })

  it('ranks restaurants by least recently ordered first', async () => {
    seed('Recent', { last_ordered_at: ts(2) })
    seed('Oldest', { last_ordered_at: ts(90) })
    seed('Middle', { last_ordered_at: ts(30) })
    renderPage()
    await screen.findByText('Oldest')
    expect(names()).toEqual(['Oldest', 'Middle', 'Recent'])
    expect([...document.querySelectorAll('.rotation-card__rank')].map((n) => n.textContent)).toEqual(['1', '2', '3'])
  })

  it('shows days since the last order and the visit count with correct pluralisation', async () => {
    seed('Today', { last_ordered_at: ts(0), order_count: 1 })
    seed('Yesterday', { last_ordered_at: ts(1), order_count: 2 })
    seed('Long', { last_ordered_at: ts(12), order_count: 5 })
    renderPage()
    await screen.findByText('Long')
    expect(screen.getByText(/Ordered today · 1 order total/)).toBeInTheDocument()
    expect(screen.getByText(/1 day ago · 2 orders total/)).toBeInTheDocument()
    expect(screen.getByText(/12 days ago · 5 orders total/)).toBeInTheDocument()
  })

  it('only lists restaurants of the active profile', async () => {
    seed('Mine')
    seed('Other', { profile_id: 'someone-else' })
    renderPage()
    await screen.findByText('Mine')
    expect(names()).toEqual(['Mine'])
  })

  it('shows address and tags', async () => {
    seed('Thai Spot', { address: '1 Main St', tags: ['thai', 'spicy'] })
    renderPage()
    expect(await screen.findByText(/1 Main St/)).toBeInTheDocument()
    expect(screen.getByText('thai')).toBeInTheDocument()
    expect(screen.getByText('spicy')).toBeInTheDocument()
  })

  describe('disliked handling', () => {
    beforeEach(() => {
      seed('Fine', { last_ordered_at: ts(5) })
      seed('Banned', { is_disliked: true, last_ordered_at: ts(6) })
      seed('PapaHates', { disliked_by: ['Papa'], last_ordered_at: ts(7) })
      seed('MamaHates', { disliked_by: ['Mama'], last_ordered_at: ts(8) })
    })

    it('hides globally banned and active-member-disliked restaurants by default', async () => {
      renderPage()
      await screen.findByText('Fine')
      expect(names()).toEqual(['MamaHates', 'Fine'])
    })

    it('reveals them with "Show disliked" and marks banned ones', async () => {
      renderPage()
      await screen.findByText('Fine')
      await userEvent.click(screen.getByRole('button', { name: 'Show disliked' }))
      expect(names()).toHaveLength(4)
      expect(names().find((n) => n.includes('Banned'))).toContain('👎')
      expect(screen.getByRole('button', { name: 'Hide disliked' })).toBeInTheDocument()
    })

    it('re-evaluates visibility when the active member changes', async () => {
      profileState.activeMember = 'Mama'
      renderPage()
      await screen.findByText('Fine')
      expect(names()).toEqual(['PapaHates', 'Fine'])
    })
  })

  describe('search', () => {
    beforeEach(() => {
      seed('Sushi Zen', { tags: ['japanese'] })
      seed('Burger Barn', { tags: ['american', 'fastfood'] })
    })

    it('filters by name (case-insensitive)', async () => {
      renderPage()
      await screen.findByText('Sushi Zen')
      await userEvent.type(screen.getByPlaceholderText('Filter restaurants...'), 'SUSHI')
      expect(names()).toEqual(['Sushi Zen'])
      expect(screen.getByText('Search Results')).toBeInTheDocument()
    })

    it('filters by tag', async () => {
      renderPage()
      await screen.findByText('Sushi Zen')
      await userEvent.type(screen.getByPlaceholderText('Filter restaurants...'), 'fastfood')
      expect(names()).toEqual(['Burger Barn'])
    })

    it('shows the empty state when nothing matches', async () => {
      renderPage()
      await screen.findByText('Sushi Zen')
      await userEvent.type(screen.getByPlaceholderText('Filter restaurants...'), 'zzz')
      expect(screen.getByText('No restaurants yet')).toBeInTheDocument()
    })
  })

  describe('proximity', () => {
    // user is at (0,0); ~1.1km per 0.01°
    beforeEach(() => {
      resetLocationState({ lat: 0, lng: 0 })
      seed('Near', { lat: 0.005, lng: 0.005, last_ordered_at: ts(1) }) // ~0.8 km
      seed('Mid', { lat: 0.03, lng: 0.03, last_ordered_at: ts(2) }) // ~4.7 km
      seed('Far', { lat: 0.2, lng: 0.2, last_ordered_at: ts(3) }) // ~31 km
      seed('NoCoords', { last_ordered_at: ts(4) })
    })

    it('shows distance badges only for restaurants with coordinates', async () => {
      renderPage()
      await screen.findByText(/Near/)
      expect(screen.getByText('0.8 km')).toBeInTheDocument()
      expect(screen.getByText('4.7 km')).toBeInTheDocument()
      expect(document.querySelectorAll('.rotation-card .tag--accent')).toHaveLength(3)
    })

    it('limits by max distance in km', async () => {
      renderPage()
      await screen.findByText(/Near/)
      await userEvent.selectOptions(screen.getByRole('combobox'), '5')
      expect(names().map((n) => n.replace(/\s*\d.*$/, ''))).toEqual(['NoCoords', 'Mid', 'Near'])
    })

    it('keeps restaurants without coordinates visible when a distance limit is set (characterization)', async () => {
      renderPage()
      await screen.findByText(/Near/)
      await userEvent.selectOptions(screen.getByRole('combobox'), '1')
      expect(names().map((n) => n.replace(/\s*\d.*$/, ''))).toEqual(['NoCoords', 'Near'])
    })

    it('interprets the limit in miles for US profiles', async () => {
      profileState.distanceUnit = 'us'
      renderPage()
      await screen.findByText(/Near/)
      // 5 mi ≈ 8.05 km => Near + Mid + NoCoords; Far (31 km ≈ 19 mi) excluded
      await userEvent.selectOptions(screen.getByRole('combobox'), '5')
      expect(names().some((n) => n.startsWith('Far'))).toBe(false)
      expect(names().some((n) => n.startsWith('Mid'))).toBe(true)
      // 1 mi ≈ 1.61 km => Mid (4.7 km) excluded
      await userEvent.selectOptions(screen.getByRole('combobox'), '1')
      expect(names().some((n) => n.startsWith('Mid'))).toBe(false)
      expect(screen.getByText('0.5 mi')).toBeInTheDocument()
    })

    it('ignores the limit without a known device location', async () => {
      resetLocationState(null)
      renderPage()
      await screen.findByText('Far')
      await userEvent.selectOptions(screen.getByRole('combobox'), '1')
      expect(names()).toHaveLength(4)
    })
  })

  describe('preferences', () => {
    it('toggles the active member like on a restaurant', async () => {
      seed('Sate House')
      renderPage()
      const like = (await screen.findAllByText('❤️'))[0]
      await userEvent.click(like)
      await waitFor(() => expect(fs.__get('restaurants', 'Sate House')!.faved_by).toEqual(['Papa']))
      await waitFor(() => expect(like).toHaveClass('btn-pref--active'))
      await userEvent.click(like)
      await waitFor(() => expect(fs.__get('restaurants', 'Sate House')!.faved_by).toEqual([]))
    })

    it('disliking as the active member hides the restaurant by default', async () => {
      seed('Sate House')
      renderPage()
      await userEvent.click((await screen.findAllByText('💔'))[0])
      await waitFor(() => expect(screen.getByText('No restaurants yet')).toBeInTheDocument())
      expect(fs.__get('restaurants', 'Sate House')!.disliked_by).toEqual(['Papa'])
    })

    it('"Ban globally" flags the restaurant for everybody and "Un-ban" reverts it', async () => {
      seed('Sate House')
      renderPage()
      await userEvent.click(await screen.findByRole('button', { name: 'Ban globally' }))
      await waitFor(() => expect(fs.__get('restaurants', 'Sate House')!.is_disliked).toBe(true))
      await userEvent.click(await screen.findByRole('button', { name: 'Show disliked' }))
      await userEvent.click(await screen.findByRole('button', { name: 'Un-ban' }))
      await waitFor(() => expect(fs.__get('restaurants', 'Sate House')!.is_disliked).toBe(false))
    })
  })

  it('links to the Sunday Tradition wheel', async () => {
    seed('Anything')
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: /Spin/ }))
    expect(screen.getByText('TRADITION PAGE')).toBeInTheDocument()
  })

  describe('known defects (flip to passing once fixed)', () => {
    it.fails('does not crash for restaurants that have no tags field', async () => {
      seed('Legacy', { tags: undefined })
      renderPage()
      expect(await screen.findByText('Legacy')).toBeInTheDocument()
      expect(screen.queryByText('BOUNDARY_CAUGHT_ERROR')).toBeNull()
    })
  })
})
