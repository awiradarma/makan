import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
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

import SundayTradition from '@/pages/SundayTradition'

const ts = fs.Timestamp.fromDate(new Date('2025-03-01T00:00:00Z'))
const seed = (name: string, over: Record<string, unknown> = {}) =>
  fs.__seed('restaurants', `p1_${name}`, {
    profile_id: 'p1',
    name,
    is_disliked: false,
    tags: [],
    order_count: 1,
    last_ordered_at: ts,
    ...over,
  })

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/tradition']}>
      <Routes>
        <Route path="/" element={<div>HOME PAGE</div>} />
        <Route path="/rotation" element={<div>ROTATION PAGE</div>} />
        <Route path="/tradition" element={<SundayTradition />} />
      </Routes>
    </MemoryRouter>
  )

const spinButton = () => screen.getByRole('button', { name: /SPIN!|Good luck/ })

// ---- deterministic animation helpers ---------------------------------------
let frames: Array<(t: number) => void> = []
const finalRotation = (rand: number) => {
  let v = 0.3 + rand * 0.4
  let rot = 0
  while (v > 0.001) {
    rot += v
    v *= 0.985
  }
  return rot
}
const TWO_PI = 2 * Math.PI
/** Which slice is physically under the pointer (12 o'clock) for a given wheel rotation. */
const expectedIndex = (rot: number, n: number) => {
  const slice = TWO_PI / n
  const pointer = (((1.5 * Math.PI - rot) % TWO_PI) + TWO_PI) % TWO_PI
  return Math.floor(pointer / slice)
}
const normalized = (rand: number) => ((finalRotation(rand) % TWO_PI) + TWO_PI) % TWO_PI
const findRand = (pred: (norm: number) => boolean) => {
  for (let r = 0; r <= 1; r += 0.005) if (pred(normalized(r))) return r
  throw new Error('no suitable random value')
}
const spinToEnd = async (rand: number) => {
  vi.spyOn(Math, 'random').mockReturnValue(rand)
  await userEvent.click(spinButton())
  act(() => {
    let guard = 0
    while (frames.length && guard++ < 10_000) frames.shift()!(0)
  })
}

beforeEach(() => {
  fs.__reset()
  resetProfileState()
  resetLocationState()
  frames = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb)
    return frames.length
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  frames = []
})

describe('SundayTradition: wheel population', () => {
  it('asks for more restaurants and disables spinning with fewer than two', async () => {
    seed('Only')
    renderPage()
    expect(await screen.findByText('Add at least 2 restaurants to the rotation to spin!')).toBeInTheDocument()
    expect(spinButton()).toBeDisabled()
  })

  it('enables spinning with two or more restaurants', async () => {
    seed('A')
    seed('B')
    renderPage()
    await screen.findByText('SPIN!')
    expect(spinButton()).toBeEnabled()
  })

  it('excludes restaurants disliked by the active member', async () => {
    seed('A')
    seed('B')
    seed('PapaHates', { disliked_by: ['Papa'] })
    renderPage()
    await screen.findByText('SPIN!')
    // with only 2 left the wheel is still spinnable; with PapaHates included there would be 3
    await spinToEnd(findRand(() => true))
    const winner = document.querySelector('.winner-card__name')!.textContent
    expect(['A', 'B']).toContain(winner)
  })

  it('only considers the active profile', async () => {
    seed('A')
    seed('Foreign', { profile_id: 'other' })
    renderPage()
    expect(await screen.findByText('Add at least 2 restaurants to the rotation to spin!')).toBeInTheDocument()
  })

  it('applies the distance filter, dropping restaurants without coordinates', async () => {
    resetLocationState({ lat: 0, lng: 0 })
    seed('Near1', { lat: 0.005, lng: 0.005 })
    seed('Near2', { lat: 0.006, lng: 0.006 })
    seed('Far', { lat: 1, lng: 1 })
    seed('NoCoords')
    renderPage()
    await screen.findByText('SPIN!')
    await userEvent.selectOptions(screen.getByRole('combobox'), '3')
    await waitFor(() => expect(spinButton()).toBeEnabled())
    await spinToEnd(findRand(() => true))
    expect(['Near1', 'Near2']).toContain(document.querySelector('.winner-card__name')!.textContent)
  })

  it('too-tight distance filter leaves too few restaurants to spin', async () => {
    resetLocationState({ lat: 0, lng: 0 })
    seed('A', { lat: 5, lng: 5 })
    seed('B', { lat: 6, lng: 6 })
    renderPage()
    await screen.findByText('SPIN!')
    await userEvent.selectOptions(screen.getByRole('combobox'), '1')
    await waitFor(() => expect(spinButton()).toBeDisabled())
  })
})

describe('SundayTradition: spinning', () => {
  beforeEach(() => {
    for (const n of ['A', 'B', 'C', 'D']) seed(n)
  })

  it('shows the spinning label while the wheel moves, then a winner', async () => {
    renderPage()
    await screen.findByText('SPIN!')
    vi.spyOn(Math, 'random').mockReturnValue(findRand((n) => n < 1.4 * Math.PI))
    await userEvent.click(spinButton())
    expect(screen.getByRole('button', { name: 'Good luck...' })).toBeDisabled()
    act(() => {
      while (frames.length) frames.shift()!(0)
    })
    expect(await screen.findByText('The winner is...')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'SPIN!' })).toBeEnabled()
  })

  it('announces the slice that ends up under the pointer', async () => {
    renderPage()
    await screen.findByText('SPIN!')
    const rand = findRand((n) => n <= 1.4 * Math.PI)
    await spinToEnd(rand)
    const names = ['A', 'B', 'C', 'D'].sort() // firestore order == id order for the fake
    const idx = expectedIndex(finalRotation(rand), 4)
    await waitFor(() => expect(document.querySelector('.winner-card__name')).not.toBeNull())
    expect(document.querySelector('.winner-card__name')!.textContent).toBe(names[idx])
  })

  it('"Try Again" dismisses the winner and allows another spin', async () => {
    renderPage()
    await screen.findByText('SPIN!')
    await spinToEnd(findRand((n) => n <= 1.4 * Math.PI))
    await userEvent.click(await screen.findByRole('button', { name: 'Try Again' }))
    expect(screen.queryByText('The winner is...')).toBeNull()
    expect(spinButton()).toBeEnabled()
  })

  it('"Let\'s go!" returns to the dashboard', async () => {
    renderPage()
    await screen.findByText('SPIN!')
    await spinToEnd(findRand((n) => n <= 1.4 * Math.PI))
    await userEvent.click(await screen.findByRole('button', { name: "Let's go!" }))
    expect(screen.getByText('HOME PAGE')).toBeInTheDocument()
  })

  it('"Back to list" opens the rotation page', async () => {
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Back to list' }))
    expect(screen.getByText('ROTATION PAGE')).toBeInTheDocument()
  })

  it('shows the winner distance when the device location and coordinates are known', async () => {
    resetLocationState({ lat: 0, lng: 0 })
    for (const n of ['A', 'B', 'C', 'D']) seed(n, { lat: 0.005, lng: 0.005 })
    renderPage()
    await screen.findByText('SPIN!')
    await spinToEnd(findRand((n) => n <= 1.4 * Math.PI))
    expect(await screen.findByText(/0\.8 km away/)).toBeInTheDocument()
  })

  it('always announces a winner even when final rotation lands in the last quarter turn', async () => {
    renderPage()
    await screen.findByText('SPIN!')
    await spinToEnd(findRand((n) => n > 1.5 * Math.PI + 0.1))
    await waitFor(() => expect(document.querySelector('.winner-card__name')).not.toBeNull(), { timeout: 300 })
  })
})

describe('SundayTradition: global bans & rotation ordering', () => {
  it('leaves globally banned restaurants off the wheel', async () => {
    seed('A')
    seed('Banned', { is_disliked: true })
    renderPage()
    // with only 1 eligible restaurant the wheel should not be spinnable
    expect(await screen.findByText('Add at least 2 restaurants to the rotation to spin!')).toBeInTheDocument()
    expect(spinButton()).toBeDisabled()
  })

  it('orders eligible restaurants by least-recently visited and notes when >12 exist', async () => {
    for (let i = 0; i < 15; i++) {
      seed(`R${String(i).padStart(2, '0')}`, {
        last_ordered_at: fs.Timestamp.fromDate(new Date(Date.UTC(2025, 0, i + 1))),
      })
    }
    renderPage()
    expect(await screen.findByText('Showing 12 least-recently visited of 15 eligible restaurants')).toBeInTheDocument()
    await spinToEnd(findRand((n) => n <= 1.4 * Math.PI))
    const winner = document.querySelector('.winner-card__name')!.textContent!
    expect(['R12', 'R13', 'R14']).not.toContain(winner)
  })
})
