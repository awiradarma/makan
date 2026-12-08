import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import { LocationProvider, useLocation } from '@/contexts/LocationContext'

type Cb = (p: any) => void
let geo: {
  getCurrentPosition: ReturnType<typeof vi.fn>
  watchPosition: ReturnType<typeof vi.fn>
  clearWatch: ReturnType<typeof vi.fn>
}
let successCbs: Cb[]
let errorCbs: Cb[]

function Probe() {
  const { location, error, loading } = useLocation()
  return (
    <div>
      <span data-testid="loading">{String(loading)}</span>
      <span data-testid="error">{error ?? ''}</span>
      <span data-testid="loc">{location ? `${location.lat},${location.lng}` : ''}</span>
    </div>
  )
}

const renderProbe = () =>
  render(
    <LocationProvider>
      <Probe />
    </LocationProvider>
  )

beforeEach(() => {
  successCbs = []
  errorCbs = []
  geo = {
    getCurrentPosition: vi.fn((ok: Cb, err: Cb) => {
      successCbs.push(ok)
      errorCbs.push(err)
    }),
    watchPosition: vi.fn((ok: Cb, err: Cb) => {
      successCbs.push(ok)
      errorCbs.push(err)
      return 42
    }),
    clearWatch: vi.fn(),
  }
  Object.defineProperty(navigator, 'geolocation', { value: geo, configurable: true })
})

describe('LocationContext', () => {
  it('starts in loading state without a location', () => {
    renderProbe()
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    expect(screen.getByTestId('loc')).toHaveTextContent('')
  })

  it('requests high-accuracy position and also watches for changes', () => {
    renderProbe()
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1)
    expect(geo.watchPosition).toHaveBeenCalledTimes(1)
    expect(geo.getCurrentPosition.mock.calls[0][2]).toMatchObject({ enableHighAccuracy: true })
  })

  it('exposes the position once the browser reports it', async () => {
    renderProbe()
    act(() => successCbs[0]({ coords: { latitude: -6.2, longitude: 106.8 } }))
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('-6.2,106.8'))
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
    expect(screen.getByTestId('error')).toHaveTextContent('')
  })

  it('updates when the watch reports a new position', async () => {
    renderProbe()
    act(() => successCbs[0]({ coords: { latitude: 1, longitude: 2 } }))
    act(() => successCbs[1]({ coords: { latitude: 3, longitude: 4 } }))
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('3,4'))
  })

  it('surfaces geolocation errors and stops loading', async () => {
    renderProbe()
    act(() => errorCbs[0]({ message: 'User denied Geolocation' }))
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('User denied Geolocation'))
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
  })

  it('clears a previous error after a later successful fix', async () => {
    renderProbe()
    act(() => errorCbs[0]({ message: 'timeout' }))
    act(() => successCbs[1]({ coords: { latitude: 1, longitude: 1 } }))
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent(''))
  })

  it('reports unsupported browsers', () => {
    Object.defineProperty(navigator, 'geolocation', { value: undefined, configurable: true })
    renderProbe()
    expect(screen.getByTestId('error')).toHaveTextContent('Geolocation is not supported by your browser')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
  })

  it('clears the watch on unmount', () => {
    const { unmount } = renderProbe()
    unmount()
    expect(geo.clearWatch).toHaveBeenCalledWith(42)
  })

  it('throws when useLocation is used outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => render(<Probe />)).toThrow(/within a LocationProvider/)
  })
})
