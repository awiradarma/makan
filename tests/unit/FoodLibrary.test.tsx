import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as fs from '../helpers/fakeFirestore'
import { profileState, resetProfileState, locationState, resetLocationState } from '../helpers/pageState'

const h = vi.hoisted(() => ({ geocode: null as any, toast: null as any }))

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
vi.mock('@/lib/geocoding', async (orig) => ({
  ...(await orig<typeof import('@/lib/geocoding')>()),
  geocodeAddress: (...a: unknown[]) => h.geocode(...a),
}))
vi.mock('react-hot-toast', () => {
  const toast: any = (...a: unknown[]) => h.toast.fn(...a)
  toast.success = (...a: unknown[]) => h.toast.success(...a)
  toast.error = (...a: unknown[]) => h.toast.error(...a)
  toast.loading = (...a: unknown[]) => h.toast.loading(...a)
  return { toast }
})

import FoodLibrary from '@/pages/FoodLibrary'

const ts = (iso: string) => fs.Timestamp.fromDate(new Date(iso))
const rid = (n: string) => `p1_${n.toLowerCase()}`

function seedRest(name: string, over: Record<string, unknown> = {}) {
  fs.__seed('restaurants', rid(name), {
    profile_id: 'p1',
    name,
    is_disliked: false,
    tags: [],
    order_count: 2,
    last_ordered_at: ts('2025-03-01T00:00:00Z'),
    ...over,
  })
}
function seedItem(restaurant: string, name: string, over: Record<string, unknown> = {}) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '_')
  fs.__seed('food_items', `p1_${rid(restaurant)}_${slug}`, {
    profile_id: 'p1',
    restaurant_id: rid(restaurant),
    restaurant_name: restaurant,
    name,
    order_count: 1,
    last_ordered_at: ts('2025-03-01T00:00:00Z'),
    tags: [],
    ...over,
  })
}

const card = (restaurant: string) => screen.getByText(restaurant, { selector: 'h3' }).closest('.card') as HTMLElement
const cardTitles = () => [...document.querySelectorAll('h3.card__title')].map((n) => n.textContent)
const itemNames = () => [...document.querySelectorAll('.library-item__name')].map((n) => n.textContent)
const itemRow = (name: string) => screen.getByText(name, { selector: '.library-item__name' }).closest('.library-item') as HTMLElement
const render_ = async (waitFor_ = 'Alpha') => {
  render(<FoodLibrary />)
  await screen.findByText(waitFor_)
}

beforeEach(() => {
  fs.__reset()
  resetProfileState()
  resetLocationState()
  h.geocode = vi.fn().mockResolvedValue(null)
  h.toast = {
    fn: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(() => 'toast-id'),
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  seedRest('Bravo', { address: 'Far Street', lat: 0.2, lng: 0.2, tags: ['burgers'] })
  seedRest('Alpha', { address: 'Near Street', lat: 0.005, lng: 0.005, tags: ['thai'] })
  seedItem('Alpha', 'Pad Thai', { tags: ['noodles'] })
  seedItem('Alpha', 'Green Curry')
  seedItem('Bravo', 'Cheeseburger')
})

describe('FoodLibrary: views', () => {
  it('groups items by restaurant, sorted by restaurant then item name', async () => {
    await render_()
    expect(cardTitles()).toEqual(['Alpha', 'Bravo'])
    expect(within(card('Alpha')).getByText('2 items')).toBeInTheDocument()
    expect(within(card('Bravo')).getByText('1 items')).toBeInTheDocument()
    expect(itemNames()).toEqual(['Green Curry', 'Pad Thai', 'Cheeseburger'])
  })

  it('shows address and tags for each restaurant', async () => {
    await render_()
    expect(within(card('Alpha')).getByText('Near Street')).toBeInTheDocument()
    expect(within(card('Alpha')).getByText('thai')).toBeInTheDocument()
  })

  it('shows a placeholder for restaurants without items', async () => {
    seedRest('Charlie')
    await render_('Charlie')
    expect(within(card('Charlie')).getByText('No items found for this restaurant')).toBeInTheDocument()
  })

  it('switches to a flat item list with the restaurant name', async () => {
    await render_()
    await userEvent.click(screen.getByRole('button', { name: 'Items' }))
    expect(itemNames()).toEqual(['Cheeseburger', 'Green Curry', 'Pad Thai'])
    expect(screen.getByText('at Bravo')).toBeInTheDocument()
    expect(cardTitles()).toEqual([])
  })

  it('only shows data of the active profile', async () => {
    seedRest('Foreign', { profile_id: 'other' })
    await render_()
    expect(screen.queryByText('Foreign')).toBeNull()
  })
})

describe('FoodLibrary: search', () => {
  it('filters restaurant view by item name and hides non-matching items', async () => {
    await render_()
    await userEvent.type(screen.getByPlaceholderText(/Search restaurants/), 'curry')
    expect(cardTitles()).toEqual(['Alpha'])
    expect(itemNames()).toEqual(['Green Curry'])
  })

  it('matches restaurant names (showing that restaurant)', async () => {
    await render_()
    await userEvent.type(screen.getByPlaceholderText(/Search restaurants/), 'bravo')
    expect(cardTitles()).toEqual(['Bravo'])
    expect(itemNames()).toEqual(['Cheeseburger'])
  })

  it('matches item tags', async () => {
    await render_()
    await userEvent.type(screen.getByPlaceholderText(/Search restaurants/), 'noodles')
    expect(itemNames()).toEqual(['Pad Thai'])
  })

  it('filters the flat item list as well', async () => {
    await render_()
    await userEvent.click(screen.getByRole('button', { name: 'Items' }))
    await userEvent.type(screen.getByPlaceholderText(/Search items/), 'burger')
    expect(itemNames()).toEqual(['Cheeseburger'])
  })

  it('shows an empty message in the item view when nothing matches', async () => {
    await render_()
    await userEvent.click(screen.getByRole('button', { name: 'Items' }))
    await userEvent.type(screen.getByPlaceholderText(/Search items/), 'zzz')
    expect(screen.getByText('No items found')).toBeInTheDocument()
  })
})

describe('FoodLibrary: distance', () => {
  it('offers distance sorting only when a location is known', async () => {
    await render_()
    expect(screen.queryByRole('option', { name: 'Distance' })).toBeNull()
  })

  it('shows distance badges and sorts nearest-first on demand', async () => {
    resetLocationState({ lat: 0, lng: 0 })
    seedRest('Aardvark', { address: 'x', lat: 0.5, lng: 0.5 }) // farthest, alphabetically first
    await render_('Aardvark')
    expect(cardTitles()).toEqual(['Aardvark', 'Alpha', 'Bravo'])
    expect(within(card('Alpha')).getByText('0.8 km')).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByRole('combobox'), 'distance')
    expect(cardTitles()).toEqual(['Alpha', 'Bravo', 'Aardvark'])
  })

  it('formats distances in miles for US profiles', async () => {
    resetLocationState({ lat: 0, lng: 0 })
    profileState.distanceUnit = 'us'
    await render_()
    expect(within(card('Alpha')).getByText('0.5 mi')).toBeInTheDocument()
  })

  it('puts restaurants without coordinates last when sorting by distance', async () => {
    resetLocationState({ lat: 0, lng: 0 })
    seedRest('Nowhere') // no lat/lng
    await render_('Nowhere')
    await userEvent.selectOptions(screen.getByRole('combobox'), 'distance')
    expect(cardTitles()).toEqual(['Alpha', 'Bravo', 'Nowhere'])
  })
})

describe('FoodLibrary: ratings & items', () => {
  const openItem = async (name: string) => {
    await userEvent.click(within(itemRow(name)).getByRole('button', { name: 'Edit' }))
    return itemRow(name)
  }
  const ratingBtns = (row: HTMLElement) => row.querySelectorAll<HTMLButtonElement>('.btn-rating')

  it('records the active member rating and the global rounded average', async () => {
    await render_()
    const row = await openItem('Pad Thai')
    await userEvent.click(ratingBtns(row)[3]) // 😋 = 4
    await waitFor(() =>
      expect(fs.__get('food_items', 'p1_p1_alpha_pad_thai')).toMatchObject({ member_ratings: { Papa: 4 }, rating: 4 })
    )
  })

  it('averages across members', async () => {
    seedItem('Alpha', 'Satay', { member_ratings: { Mama: 2 }, rating: 2 })
    await render_()
    const row = await openItem('Satay')
    await userEvent.click(ratingBtns(row)[4]) // Papa rates 5 → avg(2,5)=3.5 → 4
    await waitFor(() =>
      expect(fs.__get('food_items', 'p1_p1_alpha_satay')).toMatchObject({ member_ratings: { Mama: 2, Papa: 5 }, rating: 4 })
    )
  })

  it('clears the personal rating when the same rating is clicked again (and the global rating if none are left)', async () => {
    seedItem('Alpha', 'Satay', { member_ratings: { Papa: 5 }, rating: 5 })
    await render_()
    const row = await openItem('Satay')
    await userEvent.click(ratingBtns(row)[4])
    await waitFor(() => {
      const d = fs.__get('food_items', 'p1_p1_alpha_satay')!
      expect(d.member_ratings).toEqual({})
      expect(d.rating).toBeUndefined()
    })
  })

  it('shows the personal rating with a marker, otherwise the global rating', async () => {
    seedItem('Alpha', 'Mine', { member_ratings: { Papa: 5 }, rating: 5 })
    seedItem('Alpha', 'Theirs', { member_ratings: { Mama: 1 }, rating: 1 })
    await render_()
    expect(within(itemRow('Mine')).getByTitle('Your personal rating')).toBeInTheDocument()
    expect(within(itemRow('Theirs')).getByTitle('Global rating')).toBeInTheDocument()
  })

  it('marks an item as a staple', async () => {
    await render_()
    const row = await openItem('Green Curry')
    await userEvent.click(within(row).getByLabelText(/Staple Item/))
    await waitFor(() => expect(fs.__get('food_items', 'p1_p1_alpha_green_curry')!.is_staple).toBe(true))
  })

  it('edits item tags', async () => {
    await render_()
    const row = await openItem('Green Curry')
    await userEvent.type(within(row).getByRole('textbox'), 'coconut{Enter}')
    await waitFor(() => expect(fs.__get('food_items', 'p1_p1_alpha_green_curry')!.tags).toEqual(['coconut']))
  })
})

describe('FoodLibrary: restaurant management', () => {
  it('toggles likes / dislikes for the active member', async () => {
    await render_()
    await userEvent.click(within(card('Alpha')).getByText('❤️'))
    await waitFor(() => expect(fs.__get('restaurants', 'p1_alpha')!.faved_by).toEqual(['Papa']))
    await userEvent.click(within(card('Alpha')).getByText('💔'))
    await waitFor(() =>
      expect(fs.__get('restaurants', 'p1_alpha')).toMatchObject({ faved_by: [], disliked_by: ['Papa'] })
    )
  })

  describe('editing', () => {
    const startEdit = async (name: string) => {
      await userEvent.click(within(card(name)).getAllByRole('button', { name: 'Edit' })[0])
    }

    it('saves name, address, tags and coordinates', async () => {
      await render_()
      await startEdit('Alpha')
      const name = screen.getByDisplayValue('Alpha')
      await userEvent.clear(name)
      await userEvent.type(name, 'Alpha Prime')
      const addr = screen.getByDisplayValue('Near Street')
      await userEvent.clear(addr)
      await userEvent.type(addr, 'New Street')
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Restaurant updated', { id: 'toast-id' }))
      expect(fs.__get('restaurants', 'p1_alpha')).toMatchObject({ name: 'Alpha Prime', address: 'New Street', lat: 0.005 })
    })

    it('re-geocodes the address into the lat/lng fields on demand', async () => {
      h.geocode.mockResolvedValue({ lat: 12.5, lng: 99.5 })
      await render_()
      await startEdit('Alpha')
      await userEvent.click(screen.getByTitle('Re-geocode address'))
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Address geocoded!', { id: 'toast-id' }))
      expect(h.geocode).toHaveBeenCalledWith('Near Street')
      expect(screen.getByDisplayValue('12.5')).toBeInTheDocument()
      expect(screen.getByDisplayValue('99.5')).toBeInTheDocument()
    })

    it('reports geocoding failures', async () => {
      await render_()
      await startEdit('Alpha')
      await userEvent.click(screen.getByTitle('Re-geocode address'))
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Could not geocode address', { id: 'toast-id' }))
    })

    it('cancel closes the editor without saving', async () => {
      await render_()
      await startEdit('Alpha')
      await userEvent.type(screen.getByDisplayValue('Alpha'), ' changed')
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull()
      expect(fs.__get('restaurants', 'p1_alpha')!.name).toBe('Alpha')
    })

    it('reports save failures', async () => {
      await render_()
      await startEdit('Alpha')
      fs.__failNext('updateDoc')
      await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Failed to update restaurant', { id: 'toast-id' }))
    })
  })

  describe('deleting', () => {
    it('is only offered for restaurants without orders', async () => {
      seedRest('Unused', { order_count: 0 })
      await render_('Unused')
      expect(within(card('Unused')).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
      expect(within(card('Alpha')).queryByRole('button', { name: 'Delete' })).toBeNull()
    })

    it('deletes the restaurant and its linked food items after confirmation', async () => {
      seedRest('Unused', { order_count: 0 })
      seedItem('Unused', 'Orphan Dish')
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      await render_('Unused')
      await userEvent.click(within(card('Unused')).getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(fs.__get('restaurants', 'p1_unused')).toBeUndefined())
      expect(fs.__get('food_items', 'p1_p1_unused_orphan_dish')).toBeUndefined()
    })

    it('keeps the restaurant when not confirmed', async () => {
      seedRest('Unused', { order_count: 0 })
      vi.spyOn(window, 'confirm').mockReturnValue(false)
      await render_('Unused')
      await userEvent.click(within(card('Unused')).getByRole('button', { name: 'Delete' }))
      expect(fs.__get('restaurants', 'p1_unused')).toBeDefined()
    })
  })

  describe('merging', () => {
    it('requires a second click to confirm, then merges the source into the target', async () => {
      fs.__seed('orders', 'o1', { profile_id: 'p1', restaurant_name: 'Alpha' })
      await render_()
      await userEvent.click(within(card('Alpha')).getByRole('button', { name: 'Merge' }))
      expect(screen.getByText(/Merging/)).toBeInTheDocument()
      // the source cannot be a target for itself
      expect(within(card('Alpha')).queryByRole('button', { name: /Merge Here|Confirm\?/ })).toBeNull()

      const bravo = within(card('Bravo'))
      await userEvent.click(bravo.getByRole('button', { name: 'Merge Here' }))
      expect(bravo.getByRole('button', { name: 'Confirm?' })).toBeInTheDocument()
      expect(fs.__get('restaurants', 'p1_alpha')).toBeDefined()

      await userEvent.click(bravo.getByRole('button', { name: 'Confirm?' }))
      await waitFor(() =>
        expect(h.toast.success).toHaveBeenCalledWith('Restaurants merged successfully!', { id: 'toast-id' })
      )
      expect(fs.__get('restaurants', 'p1_alpha')).toBeUndefined()
      expect(fs.__get('restaurants', 'p1_bravo')!.order_count).toBe(4)
      expect(fs.__get('orders', 'o1')!.restaurant_name).toBe('Bravo')
      expect(fs.__all('food_items').every((i) => i.restaurant_name === 'Bravo')).toBe(true)
    })

    it('can be cancelled', async () => {
      await render_()
      await userEvent.click(within(card('Alpha')).getByRole('button', { name: 'Merge' }))
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByText(/Merging/)).toBeNull()
    })

    it('reports merge failures and leaves data intact', async () => {
      await render_()
      await userEvent.click(within(card('Alpha')).getByRole('button', { name: 'Merge' }))
      const bravo = within(card('Bravo'))
      await userEvent.click(bravo.getByRole('button', { name: 'Merge Here' }))
      fs.__failNext('commit')
      await userEvent.click(bravo.getByRole('button', { name: 'Confirm?' }))
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Failed to merge restaurants', { id: 'toast-id' }))
      expect(fs.__get('restaurants', 'p1_alpha')).toBeDefined()
    })
  })

  it('keeps denormalised restaurant names on items/orders in sync when a restaurant is renamed', async () => {
    fs.__seed('orders', 'o1', { profile_id: 'p1', restaurant_name: 'Alpha' })
    await render_()
    await userEvent.click(within(card('Alpha')).getAllByRole('button', { name: 'Edit' })[0])
    const name = screen.getByDisplayValue('Alpha')
    await userEvent.clear(name)
    await userEvent.type(name, 'Alpha Prime')
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
    expect(fs.__get('orders', 'o1')!.restaurant_name).toBe('Alpha Prime')
    expect(fs.__get('food_items', 'p1_p1_alpha_pad_thai')!.restaurant_name).toBe('Alpha Prime')
  })
})
