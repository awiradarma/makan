import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { profileState, resetProfileState, makeProfile } from '../helpers/pageState'
import pkg from '../../package.json'

const h = vi.hoisted(() => ({
  auth: { user: null as any, signOut: null as any },
  toast: { loading: null as any, success: null as any, error: null as any },
  mig: { syncRestaurantDates: null as any, migrateExistingOrdersToFoodItems: null as any, geocodeExistingRestaurants: null as any },
}))

vi.mock('@/contexts/ProfileContext', async () => {
  const { profileState } = await import('../helpers/pageState')
  return { useProfile: () => profileState }
})
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => h.auth }))
vi.mock('react-hot-toast', () => ({
  toast: {
    loading: (...a: unknown[]) => h.toast.loading(...a),
    success: (...a: unknown[]) => h.toast.success(...a),
    error: (...a: unknown[]) => h.toast.error(...a),
  },
}))
vi.mock('@/lib/migration', () => ({
  syncRestaurantDates: (...a: unknown[]) => h.mig.syncRestaurantDates(...a),
  migrateExistingOrdersToFoodItems: (...a: unknown[]) => h.mig.migrateExistingOrdersToFoodItems(...a),
  geocodeExistingRestaurants: (...a: unknown[]) => h.mig.geocodeExistingRestaurants(...a),
}))

import Settings from '@/pages/Settings'

beforeEach(() => {
  resetProfileState()
  h.auth.user = { displayName: 'Andre W', email: 'andre@example.com', photoURL: 'https://img/me.png' }
  h.auth.signOut = vi.fn()
  h.toast.loading = vi.fn(() => 'tid')
  h.toast.success = vi.fn()
  h.toast.error = vi.fn()
  h.mig.syncRestaurantDates = vi.fn().mockResolvedValue(7)
  h.mig.migrateExistingOrdersToFoodItems = vi.fn().mockResolvedValue(12)
  h.mig.geocodeExistingRestaurants = vi.fn().mockResolvedValue({ successCount: 3, attemptCount: 4 })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('Settings: account', () => {
  it('shows the signed-in user and signs out', async () => {
    render(<Settings />)
    expect(screen.getByText('Andre W')).toBeInTheDocument()
    expect(screen.getByText('andre@example.com')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(h.auth.signOut).toHaveBeenCalled()
  })

  it('shows the app version from package.json', () => {
    render(<Settings />)
    expect(screen.getByText(`Version ${pkg.version}`)).toBeInTheDocument()
  })
})

describe('Settings: profile list', () => {
  const two = () => {
    const a = makeProfile({ id: 'a', label: 'Family', default_currency: 'USD', timezone: 'America/Chicago' })
    const b = makeProfile({ id: 'b', label: 'Parents', default_currency: 'IDR', timezone: 'Asia/Jakarta', inbound_token: 'parents-xyz' })
    resetProfileState({ profiles: [a, b], activeProfile: a, activeProfileId: 'a' })
  }

  it('lists profiles with currency and timezone and marks the active one', () => {
    two()
    render(<Settings />)
    expect(screen.getByText('Family')).toBeInTheDocument()
    expect(screen.getByText('USD · America/Chicago')).toBeInTheDocument()
    expect(screen.getByText('IDR · Asia/Jakarta')).toBeInTheDocument()
    expect(screen.getAllByText('Active')).toHaveLength(1)
  })

  it('selects a profile when its card is clicked', async () => {
    two()
    render(<Settings />)
    await userEvent.click(screen.getByText('Parents'))
    expect(profileState.setActiveProfileId).toHaveBeenCalledWith('b')
  })

  it('shows the inbound email address token of the profiles', () => {
    two()
    render(<Settings />)
    expect(screen.getAllByText(/@\[your-domain\.com\]/).map((n) => n.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('family-vault-abc123'), expect.stringContaining('parents-xyz')])
    )
  })

  it('invites to create a profile when none exist', () => {
    resetProfileState({ profiles: [], activeProfile: null })
    render(<Settings />)
    expect(screen.getByText(/No profiles yet/)).toBeInTheDocument()
  })
})

describe('Settings: creating profiles', () => {
  const open = async () => {
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: '+ New' }))
  }

  it('toggles the creation form', async () => {
    await open()
    expect(screen.getByText('Create Profile')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Create Profile')).toBeNull()
  })

  it('creates a profile with the chosen currency and trimmed name, then closes the form', async () => {
    await open()
    await userEvent.type(screen.getByPlaceholderText('e.g., Parents in Bogor'), '  Parents in Bogor ')
    await userEvent.selectOptions(screen.getByRole('combobox'), 'IDR')
    await userEvent.click(screen.getByRole('button', { name: 'Create Profile' }))
    await waitFor(() =>
      expect(profileState.createProfile).toHaveBeenCalledWith('Parents in Bogor', 'IDR', expect.any(String))
    )
    await waitFor(() => expect(screen.queryByText('Create Profile')).toBeNull())
  })

  it('ignores whitespace-only names', async () => {
    await open()
    // `required` blocks a literally empty submit, so use whitespace
    await userEvent.type(screen.getByPlaceholderText('e.g., Parents in Bogor'), '   ')
    await userEvent.click(screen.getByRole('button', { name: 'Create Profile' }))
    expect(profileState.createProfile).not.toHaveBeenCalled()
  })

  it('keeps the form open when creation fails', async () => {
    profileState.createProfile.mockRejectedValue(new Error('nope'))
    await open()
    await userEvent.type(screen.getByPlaceholderText('e.g., Parents in Bogor'), 'X')
    await userEvent.click(screen.getByRole('button', { name: 'Create Profile' }))
    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Create Profile' })).toBeEnabled()
  })
})

describe('Settings: active profile options', () => {
  it('switches the distance unit', async () => {
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: 'US (miles)' }))
    expect(profileState.updateProfile).toHaveBeenCalledWith('p1', { distance_unit: 'us' })
    await userEvent.click(screen.getByRole('button', { name: 'Metric (km)' }))
    expect(profileState.updateProfile).toHaveBeenCalledWith('p1', { distance_unit: 'metric' })
  })

  it('highlights the current distance unit', () => {
    const p = makeProfile({ distance_unit: 'us' })
    resetProfileState({ profiles: [p], activeProfile: p })
    render(<Settings />)
    expect(screen.getByRole('button', { name: 'US (miles)' })).toHaveClass('btn--primary')
    expect(screen.getByRole('button', { name: 'Metric (km)' })).toHaveClass('btn--secondary')
  })

  it('does not change the active profile when options are clicked (event isolation)', async () => {
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: 'US (miles)' }))
    expect(profileState.setActiveProfileId).not.toHaveBeenCalled()
  })

  describe('family members', () => {
    it('lists the members', () => {
      render(<Settings />)
      for (const m of ['Papa', 'Mama', 'Kids']) expect(screen.getByText(m)).toBeInTheDocument()
    })

    it('removes a member', async () => {
      render(<Settings />)
      const row = screen.getByText('Mama').parentElement as HTMLElement
      await userEvent.click(within(row).getByRole('button', { name: '✕' }))
      expect(profileState.updateProfile).toHaveBeenCalledWith('p1', { family_members: ['Papa', 'Kids'] })
    })

    it('adds a member on Enter and clears the field', async () => {
      render(<Settings />)
      const input = screen.getByPlaceholderText('Add member...')
      await userEvent.type(input, '  Oma {Enter}')
      expect(profileState.updateProfile).toHaveBeenCalledWith('p1', { family_members: ['Papa', 'Mama', 'Kids', 'Oma'] })
      expect(input).toHaveValue('')
    })

    it('ignores duplicates and blank names', async () => {
      render(<Settings />)
      const input = screen.getByPlaceholderText('Add member...')
      await userEvent.type(input, 'Papa{Enter}')
      await userEvent.clear(input)
      await userEvent.type(input, '   {Enter}')
      expect(profileState.updateProfile).not.toHaveBeenCalled()
    })
  })

  describe('deleting', () => {
    it('does nothing when the confirmation is declined', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false)
      render(<Settings />)
      await userEvent.click(screen.getByRole('button', { name: 'Delete Profile' }))
      expect(profileState.deleteProfile).not.toHaveBeenCalled()
    })

    it('deletes after confirmation and reports success', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      render(<Settings />)
      await userEvent.click(screen.getByRole('button', { name: 'Delete Profile' }))
      await waitFor(() => expect(profileState.deleteProfile).toHaveBeenCalledWith('p1'))
      expect(h.toast.success).toHaveBeenCalledWith('Profile deleted', { id: 'tid' })
    })

    it('reports failures', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      profileState.deleteProfile.mockRejectedValue(new Error('denied'))
      render(<Settings />)
      await userEvent.click(screen.getByRole('button', { name: 'Delete Profile' }))
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Failed to delete profile', { id: 'tid' }))
    })
  })
})

describe('Settings: maintenance tools', () => {
  it('syncs restaurant history for the active profile', async () => {
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: /Sync Restaurant History/ }))
    await waitFor(() => expect(h.mig.syncRestaurantDates).toHaveBeenCalledWith('p1'))
    expect(h.toast.success).toHaveBeenCalledWith('Successfully synced 7 restaurants!', { id: 'tid' })
  })

  it('populates food item stats', async () => {
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: /Populate Food Item Stats/ }))
    await waitFor(() => expect(h.mig.migrateExistingOrdersToFoodItems).toHaveBeenCalledWith('p1'))
    expect(h.toast.success).toHaveBeenCalledWith('Successfully populated 12 food items!', { id: 'tid' })
  })

  it('geocodes missing locations and reports counts', async () => {
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: /Geocode Missing Locations/ }))
    await waitFor(() => expect(h.mig.geocodeExistingRestaurants).toHaveBeenCalledWith('p1'))
    expect(h.toast.success).toHaveBeenCalledWith('Successfully geocoded 3 of 4 missing locations!', { id: 'tid' })
  })

  it.each([
    ['syncRestaurantDates', /Sync Restaurant History/, 'Failed to sync history'],
    ['migrateExistingOrdersToFoodItems', /Populate Food Item Stats/, 'Failed to populate items'],
    ['geocodeExistingRestaurants', /Geocode Missing Locations/, 'Failed to geocode locations'],
  ])('reports failures of %s', async (fn, label, message) => {
    ;(h.mig as any)[fn].mockRejectedValue(new Error('boom'))
    render(<Settings />)
    await userEvent.click(screen.getByRole('button', { name: label }))
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(message, { id: 'tid' }))
  })

  it('disables the tools without an active profile', () => {
    resetProfileState({ profiles: [], activeProfile: null })
    render(<Settings />)
    for (const label of [/Sync Restaurant History/, /Populate Food Item Stats/, /Geocode Missing Locations/]) {
      expect(screen.getByRole('button', { name: label })).toBeDisabled()
    }
  })
})
