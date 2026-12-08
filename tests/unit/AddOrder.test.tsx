import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as fs from '../helpers/fakeFirestore'
import { profileState, resetProfileState } from '../helpers/pageState'

const h = vi.hoisted(() => ({
  navigate: null as any,
  geocode: null as any,
  uploadBytes: null as any,
  getDownloadURL: null as any,
  callable: null as any,
  httpsCallable: null as any,
}))

vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
vi.mock('@/lib/firebase', () => ({ db: {}, storage: { __storage: true }, functions: { __functions: true } }))
vi.mock('@/contexts/ProfileContext', async () => {
  const { profileState } = await import('../helpers/pageState')
  return { useProfile: () => profileState }
})
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => h.navigate,
}))
vi.mock('@/lib/geocoding', () => ({ geocodeAddress: (...a: unknown[]) => h.geocode(...a) }))
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, path: string) => ({ path }),
  uploadBytes: (...a: unknown[]) => h.uploadBytes(...a),
  getDownloadURL: (...a: unknown[]) => h.getDownloadURL(...a),
}))
vi.mock('firebase/functions', () => ({
  httpsCallable: (...a: unknown[]) => h.httpsCallable(...a),
}))

import AddOrder from '@/pages/AddOrder'

const NOW = new Date('2025-06-15T12:00:00Z').getTime()

const parsedReceipt = {
  restaurant_name: 'Parsed Bistro',
  restaurant_address: '9 Parsed Rd',
  date: '2025-05-20',
  items: [
    { name: 'Parsed Pasta', price: 12 },
    { name: 'Parsed Wine', price: 8 },
  ],
  total_amount: 20,
  currency: 'USD',
}

beforeEach(() => {
  fs.__reset()
  resetProfileState()
  h.navigate = vi.fn()
  h.geocode = vi.fn().mockResolvedValue(null)
  h.uploadBytes = vi.fn().mockResolvedValue({})
  h.getDownloadURL = vi.fn().mockResolvedValue('https://img.example/receipt.jpg')
  h.callable = vi.fn().mockResolvedValue({ data: parsedReceipt })
  h.httpsCallable = vi.fn(() => h.callable)
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(window, 'alert').mockImplementation(() => {})
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})

const dateInput = () => document.querySelector('input[type="date"]') as HTMLInputElement
const openManual = async () => {
  render(<AddOrder />)
  await userEvent.click(screen.getByRole('button', { name: /Manual Entry/ }))
}
const fillBasics = async (name = 'Nasi Goreng Pak Haji', item = 'Nasi Goreng', price = '25') => {
  await userEvent.type(screen.getByPlaceholderText('e.g., Nasi Goreng Pak Haji'), name)
  await userEvent.type(screen.getByPlaceholderText('Item name'), item)
  await userEvent.type(screen.getByPlaceholderText('Price'), price)
  await userEvent.type(screen.getByPlaceholderText('Total amount'), price)
}
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save Order' }))
const ordersOf = () => fs.__all('orders')

describe('AddOrder: navigation between modes', () => {
  it('offers photo and manual entry', () => {
    render(<AddOrder />)
    expect(screen.getByRole('button', { name: /Upload Receipt Photo/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Manual Entry/ })).toBeInTheDocument()
  })

  it('cancel on the chooser goes back to the dashboard', async () => {
    render(<AddOrder />)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(h.navigate).toHaveBeenCalledWith('/')
  })

  it('warns when there is no active profile', () => {
    profileState.activeProfile = null
    render(<AddOrder />)
    expect(screen.getByText('No profile selected')).toBeInTheDocument()
  })

  it('manual mode cancel returns to the dashboard', async () => {
    await openManual()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(h.navigate).toHaveBeenCalledWith('/')
  })

  it('photo mode "Back" returns to the chooser', async () => {
    render(<AddOrder />)
    await userEvent.click(screen.getByRole('button', { name: /Upload Receipt Photo/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: /Manual Entry/ })).toBeInTheDocument()
  })
})

describe('AddOrder: manual form', () => {
  it('defaults currency to the profile currency and date to today', async () => {
    resetProfileState({ activeProfile: { ...profileState.activeProfile, default_currency: 'IDR' } })
    await openManual()
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('IDR')
    expect(dateInput().value).toBe('2025-06-15')
  })

  it('disables Save until a restaurant name is entered', async () => {
    await openManual()
    expect(screen.getByRole('button', { name: 'Save Order' })).toBeDisabled()
    await userEvent.type(screen.getByPlaceholderText('e.g., Nasi Goreng Pak Haji'), 'X')
    expect(screen.getByRole('button', { name: 'Save Order' })).toBeEnabled()
  })

  it('adds and removes item rows (the last row cannot be removed)', async () => {
    await openManual()
    expect(screen.queryByRole('button', { name: '✕' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '+ Add item' }))
    expect(screen.getAllByPlaceholderText('Item name')).toHaveLength(2)
    const removers = screen.getAllByRole('button', { name: '✕' })
    expect(removers).toHaveLength(2)
    await userEvent.click(removers[0])
    expect(screen.getAllByPlaceholderText('Item name')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '✕' })).toBeNull()
  })
})

describe('AddOrder: saving a manual order', () => {
  it('stores a confirmed Manual order, then returns to the dashboard', async () => {
    await openManual()
    await fillBasics('  Nasi Goreng Pak Haji  ')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))

    const [order] = ordersOf()
    expect(order).toMatchObject({
      profile_id: 'p1',
      restaurant_name: 'Nasi Goreng Pak Haji',
      order_type: 'Manual',
      status: 'confirmed',
      currency: 'USD',
      total_amount: 25,
      restaurant_address: '',
      image_url: '',
    })
    expect(order.items).toEqual([{ name: 'Nasi Goreng', price: 25, tags: [] }])
    expect(order.created_at).toBeInstanceOf(fs.Timestamp)
  })

  it('drops items without a name', async () => {
    await openManual()
    await fillBasics()
    await userEvent.click(screen.getByRole('button', { name: '+ Add item' }))
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(ordersOf()[0].items).toHaveLength(1)
  })

  it('creates the restaurant with count 1, tags and no address', async () => {
    await openManual()
    await fillBasics('Sate Khas')
    await userEvent.type(screen.getByPlaceholderText('cuisine or vibe tags...'), 'indonesian{Enter}')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(fs.__get('restaurants', 'p1_sate khas')).toMatchObject({
      profile_id: 'p1',
      name: 'Sate Khas',
      address: null,
      tags: ['indonesian'],
      is_disliked: false,
      order_count: 1,
    })
    expect(h.geocode).not.toHaveBeenCalled()
  })

  it('updates food item statistics immediately for manual (confirmed) orders', async () => {
    await openManual()
    await fillBasics('Sate Khas', 'Sate Ayam')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    const items = fs.__all('food_items')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ name: 'Sate Ayam', order_count: 1, restaurant_name: 'Sate Khas' })
  })

  it('stores the chosen currency', async () => {
    await openManual()
    await userEvent.selectOptions(screen.getAllByRole('combobox')[0], 'IDR')
    await fillBasics('Warung', 'Soto', '15000')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(ordersOf()[0].currency).toBe('IDR')
  })

  it('reports save failures with an alert and keeps the user on the form', async () => {
    await openManual()
    await fillBasics()
    fs.__failNext('addDoc', new Error('permission-denied'))
    await save()
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('permission-denied')))
    expect(h.navigate).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save Order' })).toBeEnabled()
  })

  describe('existing restaurants', () => {
    const seedExisting = (extra: Record<string, unknown> = {}) =>
      fs.__seed('restaurants', 'p1_sate khas', {
        profile_id: 'p1',
        name: 'Sate Khas',
        address: '1 Old St',
        lat: 1,
        lng: 2,
        tags: ['grill'],
        is_disliked: false,
        order_count: 4,
        last_ordered_at: fs.Timestamp.fromDate(new Date('2025-06-01T00:00:00Z')),
        ...extra,
      })

    it('increments the visit count', async () => {
      seedExisting()
      await openManual()
      await fillBasics('Sate Khas')
      await save()
      await waitFor(() => expect(h.navigate).toHaveBeenCalled())
      expect(fs.__get('restaurants', 'p1_sate khas')!.order_count).toBe(5)
    })

    it('matches the restaurant case-insensitively', async () => {
      seedExisting()
      await openManual()
      await fillBasics('SATE KHAS')
      await save()
      await waitFor(() => expect(h.navigate).toHaveBeenCalled())
      expect(fs.__all('restaurants')).toHaveLength(1)
    })

    it('advances last_ordered_at for newer orders only', async () => {
      seedExisting()
      await openManual()
      await fillBasics('Sate Khas')
      await save() // today (2025-06-15) is newer than 2025-06-01
      await waitFor(() => expect(h.navigate).toHaveBeenCalled())
      expect(fs.__get('restaurants', 'p1_sate khas')!.last_ordered_at.toDate().toLocaleDateString('en-CA')).toBe(
        '2025-06-15'
      )
    })

    it('does not move last_ordered_at backwards when backdating an order', async () => {
      seedExisting()
      await openManual()
      await fillBasics('Sate Khas')
      await userEvent.clear(dateInput())
      await userEvent.type(dateInput(), '2025-01-10')
      await save()
      await waitFor(() => expect(h.navigate).toHaveBeenCalled())
      const rest = fs.__get('restaurants', 'p1_sate khas')!
      expect(rest.last_ordered_at.toDate().toISOString()).toBe('2025-06-01T00:00:00.000Z')
      expect(rest.order_count).toBe(5)
    })
  })
})

describe('AddOrder: geocoding', () => {
  it('geocodes the address of a new restaurant and stores coordinates', async () => {
    h.geocode.mockResolvedValue({ lat: -6.2, lng: 106.8 })
    await openManual()
    await fillBasics('Sate Khas')
    await userEvent.type(screen.getByPlaceholderText('e.g., 123 Main St, Jakarta'), '  Jl. Sudirman 1  ')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(h.geocode).toHaveBeenCalledWith('Jl. Sudirman 1')
    expect(fs.__get('restaurants', 'p1_sate khas')).toMatchObject({ address: 'Jl. Sudirman 1', lat: -6.2, lng: 106.8 })
  })

  it('still saves the order when geocoding finds nothing', async () => {
    await openManual()
    await fillBasics('Sate Khas')
    await userEvent.type(screen.getByPlaceholderText('e.g., 123 Main St, Jakarta'), 'Nowhere')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    const rest = fs.__get('restaurants', 'p1_sate khas')!
    expect(rest.address).toBe('Nowhere')
    expect(rest.lat).toBeUndefined()
  })

  it('skips geocoding when the address is unchanged and coordinates are known', async () => {
    fs.__seed('restaurants', 'p1_sate khas', {
      profile_id: 'p1',
      name: 'Sate Khas',
      address: 'Same St',
      lat: 1,
      lng: 2,
      tags: [],
      order_count: 1,
      last_ordered_at: fs.Timestamp.fromDate(new Date('2025-01-01T00:00:00Z')),
    })
    await openManual()
    await fillBasics('Sate Khas')
    await userEvent.type(screen.getByPlaceholderText('e.g., 123 Main St, Jakarta'), 'Same St')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(h.geocode).not.toHaveBeenCalled()
  })

  it('re-geocodes when the address changed', async () => {
    h.geocode.mockResolvedValue({ lat: 9, lng: 9 })
    fs.__seed('restaurants', 'p1_sate khas', {
      profile_id: 'p1',
      name: 'Sate Khas',
      address: 'Old St',
      lat: 1,
      lng: 2,
      tags: [],
      order_count: 1,
      last_ordered_at: fs.Timestamp.fromDate(new Date('2025-01-01T00:00:00Z')),
    })
    await openManual()
    await fillBasics('Sate Khas')
    await userEvent.type(screen.getByPlaceholderText('e.g., 123 Main St, Jakarta'), 'New St')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(fs.__get('restaurants', 'p1_sate khas')).toMatchObject({ address: 'New St', lat: 9, lng: 9 })
  })
})

describe('AddOrder: receipt photo flow', () => {
  const choosePhoto = async (file = new File(['abc'], 'receipt.png', { type: 'image/png' })) => {
    render(<AddOrder />)
    await userEvent.click(screen.getByRole('button', { name: /Upload Receipt Photo/ }))
    await userEvent.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file)
    return file
  }

  it('shows a preview and offers AI parsing once a file is chosen', async () => {
    await choosePhoto()
    expect(screen.getByAltText('Receipt preview')).toHaveAttribute('src', 'blob:preview')
    expect(screen.getByRole('button', { name: 'Parse with AI' })).toBeInTheDocument()
  })

  it('uploads the image under receipts/<profile>/ and calls the parse function', async () => {
    const file = await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')

    expect(h.uploadBytes).toHaveBeenCalledTimes(1)
    const [storageRef, uploaded] = h.uploadBytes.mock.calls[0]
    expect(storageRef.path).toMatch(/^receipts\/p1\/\d+_receipt\.png$/)
    expect(uploaded).toBe(file)
    expect(h.httpsCallable).toHaveBeenCalledWith({ __functions: true }, 'parseReceiptPhoto')
    expect(h.callable).toHaveBeenCalledWith(expect.objectContaining({ profile_id: 'p1', base64_image: 'YWJj' }))
  })

  it('pre-fills the review form from the parsed receipt', async () => {
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')
    expect(screen.getByPlaceholderText('e.g., Nasi Goreng Pak Haji')).toHaveValue('Parsed Bistro')
    expect(screen.getByPlaceholderText('e.g., 123 Main St, Jakarta')).toHaveValue('9 Parsed Rd')
    expect(dateInput().value).toBe('2025-05-20')
    expect(screen.getAllByPlaceholderText('Item name').map((i) => (i as HTMLInputElement).value)).toEqual([
      'Parsed Pasta',
      'Parsed Wine',
    ])
    expect(screen.getByPlaceholderText('Total amount')).toHaveValue(20)
    expect(screen.getByText(/AI-parsed/)).toBeInTheDocument()
  })

  it('saves reviewed photo orders as confirmed with the image url and updates food item stats', async () => {
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))

    expect(ordersOf()[0]).toMatchObject({
      order_type: 'Photo',
      status: 'confirmed',
      image_url: 'https://img.example/receipt.jpg',
      restaurant_name: 'Parsed Bistro',
    })
    expect(fs.__all('food_items')).toHaveLength(2)
    expect(fs.__get('restaurants', 'p1_parsed bistro')).toBeDefined()
  })

  it('revokes object URL preview when going back or unmounting', async () => {
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
  })

  it('sanitizes "/" in restaurant names when creating the restaurant doc ID', async () => {
    await openManual()
    await fillBasics('Cafe A/B', 'Latte', '5')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(fs.__get('restaurants', 'p1_cafe a_b')).toMatchObject({ name: 'Cafe A/B', order_count: 1 })
  })

  it('falls back to a blank review form when the upload itself fails', async () => {
    h.uploadBytes.mockRejectedValue(new Error('storage unavailable'))
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')
    expect(screen.getByPlaceholderText('e.g., Nasi Goreng Pak Haji')).toHaveValue('')
    expect(h.callable).not.toHaveBeenCalled()
  })

  it('review "Back" returns to the chooser', async () => {
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: /Manual Entry/ })).toBeInTheDocument()
  })

  it('recovers (stops the spinner, falls back to manual review) when the parse function fails', async () => {
    h.callable.mockRejectedValue(new Error('gemini unavailable'))
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')
    expect(screen.getByPlaceholderText('e.g., Nasi Goreng Pak Haji')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Save Order' })).toBeDisabled() // disabled only because name is blank, not loading
  })

  it('forwards the real mime type of the photo to the parse function', async () => {
    await choosePhoto()
    await userEvent.click(screen.getByRole('button', { name: 'Parse with AI' }))
    await screen.findByText('Review Order')
    expect(h.callable).toHaveBeenCalledWith(expect.objectContaining({ mime_type: 'image/png' }))
  })
})

describe('AddOrder: tag preservation & local dates', () => {
  it('preserves existing restaurant tags when logging another order', async () => {
    fs.__seed('restaurants', 'p1_sate khas', {
      profile_id: 'p1',
      name: 'Sate Khas',
      tags: ['grill', 'favourite'],
      is_disliked: false,
      order_count: 1,
      last_ordered_at: fs.Timestamp.fromDate(new Date('2025-01-01T00:00:00Z')),
    })
    await openManual()
    await fillBasics('Sate Khas')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    expect(fs.__get('restaurants', 'p1_sate khas')!.tags).toEqual(['grill', 'favourite'])
  })

  it('defaults the date field to the local calendar day in the evening (no UTC off-by-one)', async () => {
    vi.setSystemTime(new Date('2025-06-16T01:00:00Z')) // 20:00 on Jun 15 in America/Chicago
    await openManual()
    expect(dateInput().value).toBe('2025-06-15')
  })

  it('stores the chosen day as the same local calendar day', async () => {
    await openManual()
    await fillBasics()
    await userEvent.clear(dateInput())
    await userEvent.type(dateInput(), '2025-03-10')
    await save()
    await waitFor(() => expect(h.navigate).toHaveBeenCalled())
    const saved: Date = ordersOf()[0].ordered_at.toDate()
    expect(saved.toLocaleDateString('en-CA')).toBe('2025-03-10')
  })
})
