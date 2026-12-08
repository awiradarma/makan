import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  calculateDistance,
  formatDistance,
  geocodeAddress,
  kmToMiles,
  sleep,
} from '@/lib/geocoding'

const okResponse = (body: unknown) => ({ ok: true, statusText: 'OK', json: async () => body })
const emptyResponse = () => okResponse([])

function mockFetch(responder: (url: URL) => unknown) {
  const fn = vi.fn(async (input: string | URL) => responder(new URL(input.toString())))
  vi.stubGlobal('fetch', fn)
  return fn
}
const queriesOf = (fn: ReturnType<typeof mockFetch>) =>
  fn.mock.calls.map(([u]) => new URL(u.toString()).searchParams)

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('calculateDistance (haversine)', () => {
  it('is zero for identical points', () => {
    expect(calculateDistance(-6.2, 106.8, -6.2, 106.8)).toBeCloseTo(0, 6)
  })

  it('matches known city distances', () => {
    // Jakarta -> Bandung ≈ 116 km
    expect(calculateDistance(-6.2088, 106.8456, -6.9175, 107.6191)).toBeGreaterThan(110)
    expect(calculateDistance(-6.2088, 106.8456, -6.9175, 107.6191)).toBeLessThan(125)
    // New York -> Los Angeles ≈ 3936 km
    expect(calculateDistance(40.7128, -74.006, 34.0522, -118.2437)).toBeCloseTo(3936, -2)
  })

  it('is symmetric', () => {
    const ab = calculateDistance(10, 20, 30, 40)
    const ba = calculateDistance(30, 40, 10, 20)
    expect(ab).toBeCloseTo(ba, 9)
  })

  it('handles crossing the antimeridian', () => {
    expect(calculateDistance(0, 179.5, 0, -179.5)).toBeCloseTo(111.19, 1)
  })
})

describe('unit conversion + formatting', () => {
  it('converts km to miles', () => {
    expect(kmToMiles(10)).toBeCloseTo(6.21371, 5)
    expect(kmToMiles(0)).toBe(0)
  })

  it('formats metric distances', () => {
    expect(formatDistance(0.05, 'metric')).toBe('< 0.1 km')
    expect(formatDistance(1.234, 'metric')).toBe('1.2 km')
    expect(formatDistance(12, 'metric')).toBe('12.0 km')
  })

  it('formats US distances', () => {
    expect(formatDistance(0.1, 'us')).toBe('< 0.1 mi')
    expect(formatDistance(10, 'us')).toBe('6.2 mi')
  })

  it('uses the exact 0.1 threshold boundary', () => {
    expect(formatDistance(0.1, 'metric')).toBe('0.1 km')
  })
})

describe('sleep', () => {
  it('resolves after the given duration', async () => {
    vi.useFakeTimers()
    try {
      let done = false
      const p = sleep(500).then(() => {
        done = true
      })
      await vi.advanceTimersByTimeAsync(499)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await p
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('geocodeAddress', () => {
  it('returns null without calling the network for empty / whitespace input', async () => {
    const fetchFn = mockFetch(() => emptyResponse())
    expect(await geocodeAddress('')).toBeNull()
    expect(await geocodeAddress('   ')).toBeNull()
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('returns parsed coordinates from the first successful attempt', async () => {
    const fetchFn = mockFetch(() => okResponse([{ lat: '-6.2', lon: '106.8' }]))
    const result = await geocodeAddress('Jl. Sudirman, Jakarta')
    expect(result).toEqual({ lat: -6.2, lng: 106.8 })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('queries Nominatim JSON search with limit=1', async () => {
    const fetchFn = mockFetch(() => okResponse([{ lat: '1', lon: '2' }]))
    await geocodeAddress('1 Infinite Loop')
    const url = new URL(fetchFn.mock.calls[0][0].toString())
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search')
    expect(url.searchParams.get('format')).toBe('json')
    expect(url.searchParams.get('limit')).toBe('1')
    expect(url.searchParams.get('q')).toBe('1 Infinite Loop')
  })

  it('trims the address before the first attempt', async () => {
    const fetchFn = mockFetch(() => okResponse([{ lat: '1', lon: '2' }]))
    await geocodeAddress('   Some Street 1   ')
    expect(queriesOf(fetchFn)[0].get('q')).toBe('Some Street 1')
  })

  it('falls back to a cleaned address (suite stripped) when the raw one fails', async () => {
    const fetchFn = mockFetch((url) =>
      url.searchParams.get('q')!.toLowerCase().includes('suite')
        ? emptyResponse()
        : okResponse([{ lat: '30.1', lon: '-97.7' }])
    )
    const result = await geocodeAddress('500 Congress Ave Suite 100, Austin TX', 0)
    expect(result).toEqual({ lat: 30.1, lng: -97.7 })
    const qs = queriesOf(fetchFn).map((p) => p.get('q')!)
    expect(qs[0]).toContain('Suite 100')
    expect(qs[1]).not.toMatch(/suite/i)
  })

  it('strips Indonesian "No." and "Blok" tokens when cleaning', async () => {
    const fetchFn = mockFetch(() => emptyResponse())
    await geocodeAddress('Jl. Kemang Raya No. 12 Blok A5, Jakarta', 0)
    const cleaned = queriesOf(fetchFn)[1].get('q')!
    expect(cleaned).not.toMatch(/no\.?\s*12/i)
    expect(cleaned).not.toMatch(/blok/i)
  })

  it('strips "#101" style unit numbers when cleaning', async () => {
    const fetchFn = mockFetch(() => emptyResponse())
    await geocodeAddress('100 Main St #101, Austin', 0)
    const cleaned = queriesOf(fetchFn)[1].get('q')!
    expect(cleaned).not.toContain('#101')
  })

  it('adds countrycodes=us for US-looking addresses', async () => {
    const fetchFn = mockFetch(() => emptyResponse())
    await geocodeAddress('500 Congress Ave, Austin, TX', 0)
    expect(queriesOf(fetchFn).some((p) => p.get('countrycodes') === 'us')).toBe(true)
  })

  it('does not treat ordinary words/"ID" in an Indonesian address as a US state hint', async () => {
    const fetchFn = mockFetch(() => emptyResponse())
    await geocodeAddress('Jl. Kemang Raya, Jakarta Selatan, ID', 0)
    expect(queriesOf(fetchFn).some((p) => p.get('countrycodes') === 'us')).toBe(false)
    expect(queriesOf(fetchFn).some((p) => p.get('countrycodes') === 'id')).toBe(true)
  })

  it('adds countrycodes=id for Indonesian city names and 5-digit postal codes', async () => {
    const byCity = mockFetch(() => emptyResponse())
    await geocodeAddress('Jl. Raya Ubud, Bali', 0)
    expect(queriesOf(byCity).some((p) => p.get('countrycodes') === 'id')).toBe(true)

    const byZip = mockFetch(() => emptyResponse())
    await geocodeAddress('Jl. Melati 3, 40115', 0)
    expect(queriesOf(byZip).some((p) => p.get('countrycodes') === 'id')).toBe(true)
  })

  it('tries a first+last segment minimal query as a last resort', async () => {
    const fetchFn = mockFetch(() => emptyResponse())
    await geocodeAddress('Foo Plaza, Level 9, Barville, Zedland', 0)
    const qs = queriesOf(fetchFn).map((p) => p.get('q')!)
    expect(qs[qs.length - 1]).toBe('Foo Plaza, Zedland')
  })

  it('returns null when every attempt comes back empty', async () => {
    mockFetch(() => emptyResponse())
    expect(await geocodeAddress('Nowhere, Nothing', 0)).toBeNull()
  })

  it('treats non-OK responses as a miss and keeps trying', async () => {
    let calls = 0
    mockFetch(() => {
      calls++
      return calls === 1
        ? { ok: false, statusText: 'Too Many Requests', json: async () => [] }
        : okResponse([{ lat: '5', lon: '6' }])
    })
    expect(await geocodeAddress('Somewhere 1', 0)).toEqual({ lat: 5, lng: 6 })
    expect(calls).toBe(2)
  })

  it('swallows network errors and returns null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    expect(await geocodeAddress('Somewhere 1', 0)).toBeNull()
  })

  it('waits between Nominatim attempts (1 req/sec policy)', async () => {
    vi.useFakeTimers()
    try {
      const fetchFn = mockFetch(() => emptyResponse())
      const p = geocodeAddress('Foo Plaza, Level 9, Barville, Zedland')
      await vi.advanceTimersByTimeAsync(0)
      // after the first tick only a single request should have been fired
      expect(fetchFn.mock.calls.length).toBeLessThanOrEqual(1)
      await vi.runAllTimersAsync()
      await p
      expect(fetchFn.mock.calls.length).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })
})
