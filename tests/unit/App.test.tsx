import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { profileState, resetProfileState, makeProfile } from '../helpers/pageState'

const h = vi.hoisted(() => ({ auth: { user: null as any, loading: false } }))

vi.mock('@/contexts/AuthContext', async () => {
  const React = await import('react')
  return {
    AuthProvider: ({ children }: any) => React.createElement(React.Fragment, null, children),
    useAuth: () => h.auth,
  }
})
vi.mock('@/contexts/ProfileContext', async () => {
  const React = await import('react')
  const { profileState } = await import('../helpers/pageState')
  return {
    ProfileProvider: ({ children }: any) => React.createElement(React.Fragment, null, children),
    useProfile: () => profileState,
  }
})
vi.mock('@/contexts/LocationContext', async () => {
  const React = await import('react')
  return { LocationProvider: ({ children }: any) => React.createElement(React.Fragment, null, children) }
})
vi.mock('react-hot-toast', () => ({ Toaster: () => null, toast: {} }))

const { stub } = vi.hoisted(() => ({
  stub: (label: string) => async () => {
    const React = await import('react')
    return { default: () => React.createElement('div', null, label) }
  },
}))
vi.mock('@/pages/Login', stub('LOGIN PAGE'))
vi.mock('@/pages/Dashboard', stub('DASHBOARD PAGE'))
vi.mock('@/pages/Rotation', stub('ROTATION PAGE'))
vi.mock('@/pages/AddOrder', stub('ADD ORDER PAGE'))
vi.mock('@/pages/Settings', stub('SETTINGS PAGE'))
vi.mock('@/pages/OrderDetail', stub('ORDER DETAIL PAGE'))
vi.mock('@/pages/FoodLibrary', stub('LIBRARY PAGE'))
vi.mock('@/pages/SundayTradition', stub('TRADITION PAGE'))

import App from '@/App'

const renderApp = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  )

beforeEach(() => {
  h.auth.user = { uid: 'u1' }
  h.auth.loading = false
  resetProfileState()
})

describe('App shell: auth gating', () => {
  it('shows a spinner while auth is resolving', () => {
    h.auth.loading = true
    renderApp()
    expect(document.querySelector('.loading-screen .spinner')).not.toBeNull()
    expect(screen.queryByText('DASHBOARD PAGE')).toBeNull()
  })

  it('shows the login page for signed-out users, without the app chrome', async () => {
    h.auth.user = null
    renderApp()
    expect(await screen.findByText('LOGIN PAGE')).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByLabelText('Add order')).toBeNull()
  })
})

describe('App shell: routing', () => {
  it.each([
    ['/', 'DASHBOARD PAGE'],
    ['/rotation', 'ROTATION PAGE'],
    ['/tradition', 'TRADITION PAGE'],
    ['/library', 'LIBRARY PAGE'],
    ['/add', 'ADD ORDER PAGE'],
    ['/order/abc', 'ORDER DETAIL PAGE'],
    ['/settings', 'SETTINGS PAGE'],
  ])('renders %s', async (path, label) => {
    renderApp(path)
    expect(await screen.findByText(label)).toBeInTheDocument()
  })

  it('redirects unknown routes to the dashboard', async () => {
    renderApp('/does/not/exist')
    expect(await screen.findByText('DASHBOARD PAGE')).toBeInTheDocument()
  })

  it('bottom navigation switches pages and marks the active tab', async () => {
    renderApp()
    await screen.findByText('DASHBOARD PAGE')
    const nav = screen.getByRole('navigation')
    const link = (name: RegExp) => within_(nav, name)
    await userEvent.click(link(/Rotation/))
    expect(await screen.findByText('ROTATION PAGE')).toBeInTheDocument()
    expect(link(/Rotation/)).toHaveClass('bottom-nav__item--active')
    expect(link(/Home/)).not.toHaveClass('bottom-nav__item--active')
    await userEvent.click(link(/Library/))
    expect(await screen.findByText('LIBRARY PAGE')).toBeInTheDocument()
    await userEvent.click(link(/Settings/))
    expect(await screen.findByText('SETTINGS PAGE')).toBeInTheDocument()
    await userEvent.click(link(/Home/))
    expect(await screen.findByText('DASHBOARD PAGE')).toBeInTheDocument()
  })

  it('the floating button opens the add-order page', async () => {
    renderApp()
    await screen.findByText('DASHBOARD PAGE')
    await userEvent.click(screen.getByLabelText('Add order'))
    expect(await screen.findByText('ADD ORDER PAGE')).toBeInTheDocument()
  })

  it('the logo returns home', async () => {
    renderApp('/settings')
    await screen.findByText('SETTINGS PAGE')
    await userEvent.click(screen.getByText('🍜'))
    expect(await screen.findByText('DASHBOARD PAGE')).toBeInTheDocument()
  })
})

function within_(nav: HTMLElement, name: RegExp) {
  const el = [...nav.querySelectorAll('a')].find((a) => name.test(a.textContent ?? ''))
  if (!el) throw new Error(`nav link ${name} not found`)
  return el as HTMLElement
}

describe('App shell: switchers', () => {
  it('hides the profile switcher when there is only one profile', () => {
    renderApp()
    expect(screen.queryByText('▼', { selector: '.switcher-arrow' })).toBeInTheDocument() // member switcher only
    expect(document.querySelectorAll('.profile-switcher')).toHaveLength(1)
  })

  it('lets the user switch between multiple profiles', async () => {
    const a = makeProfile({ id: 'a', label: 'Family' })
    const b = makeProfile({ id: 'b', label: 'Parents' })
    resetProfileState({ profiles: [a, b], activeProfile: a, activeProfileId: 'a' })
    renderApp()
    expect(document.querySelectorAll('.profile-switcher')).toHaveLength(2)
    await userEvent.click(screen.getByText('Family'))
    await userEvent.click(screen.getByRole('button', { name: 'Parents' }))
    expect(profileState.setActiveProfileId).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('button', { name: 'Parents' })).toBeNull() // dropdown closed
  })

  it('shows the active member and lets the user switch member', async () => {
    renderApp()
    await userEvent.click(screen.getByText('Papa'))
    await userEvent.click(screen.getByRole('button', { name: 'Mama' }))
    expect(profileState.setActiveMember).toHaveBeenCalledWith('Mama')
  })

  it('shows a generic label when no member is selected', () => {
    profileState.activeMember = null
    renderApp()
    expect(screen.getByText('Member')).toBeInTheDocument()
  })

  it('highlights the currently active member in the dropdown', async () => {
    renderApp()
    await userEvent.click(screen.getByText('Papa'))
    const items = [...document.querySelectorAll('.profile-switcher__item')]
    expect(items.find((i) => i.textContent === 'Papa')).toHaveClass('profile-switcher__item--active')
    expect(items.find((i) => i.textContent === 'Mama')).not.toHaveClass('profile-switcher__item--active')
  })

  it('theme toggle shows the opposite theme icon and toggles', async () => {
    const { unmount } = renderApp()
    expect(screen.getByLabelText('Toggle theme')).toHaveTextContent('🌙')
    await userEvent.click(screen.getByLabelText('Toggle theme'))
    expect(profileState.toggleTheme).toHaveBeenCalled()
    unmount()
    profileState.theme = 'dark'
    renderApp()
    expect(screen.getByLabelText('Toggle theme')).toHaveTextContent('☀️')
  })
})
