import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createAdminFake } from '../helpers/adminFake'

const h = vi.hoisted(() => {
  class FakeHttpsError extends Error {
    constructor(public code: string, message: string) {
      super(message)
    }
  }
  return { admin: null as any, parse: null as any, FakeHttpsError }
})

vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_opts: unknown, handler: unknown) => handler,
  HttpsError: h.FakeHttpsError,
}))
vi.mock('firebase-admin', () => ({
  get firestore() {
    return h.admin.firestore
  },
}))
vi.mock('../../functions/src/parser', () => ({
  parseReceiptFromImage: (...a: unknown[]) => h.parse(...a),
}))

import { parseReceiptPhoto } from '../../functions/src/photoParser'

const handler = parseReceiptPhoto as unknown as (req: any) => Promise<any>

const parsed = {
  restaurant_name: 'Sushi Place',
  restaurant_address: null,
  restaurant_tags: [],
  date: '2025-03-10',
  items: [],
  total_amount: 10,
  currency: 'USD',
}

const req = (data: unknown, uid: string | null = 'u1') => ({
  auth: uid ? { uid } : undefined,
  data,
})
const expectCode = async (p: Promise<unknown>, code: string) => {
  await expect(p).rejects.toMatchObject({ code })
}

beforeEach(() => {
  h.admin = createAdminFake()
  h.admin.seed('profiles', 'prof1', { members: ['u1', 'u2'], timezone: 'America/Chicago' })
  h.parse = vi.fn().mockResolvedValue({ ...parsed })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('parseReceiptPhoto', () => {
  it('rejects unauthenticated callers', async () => {
    await expectCode(handler(req({ base64_image: 'x', profile_id: 'prof1' }, null)), 'unauthenticated')
    expect(h.parse).not.toHaveBeenCalled()
  })

  it('requires base64_image and profile_id', async () => {
    await expectCode(handler(req({ profile_id: 'prof1' })), 'invalid-argument')
    await expectCode(handler(req({ base64_image: 'x' })), 'invalid-argument')
    await expectCode(handler(req({})), 'invalid-argument')
  })

  it('returns not-found for unknown profiles', async () => {
    await expectCode(handler(req({ base64_image: 'x', profile_id: 'ghost' })), 'not-found')
  })

  it('rejects users who are not members of the profile', async () => {
    await expectCode(handler(req({ base64_image: 'x', profile_id: 'prof1' }, 'intruder')), 'permission-denied')
    expect(h.parse).not.toHaveBeenCalled()
  })

  it('rejects profiles that have no members list', async () => {
    h.admin.seed('profiles', 'legacy', { label: 'no members' })
    await expectCode(handler(req({ base64_image: 'x', profile_id: 'legacy' })), 'permission-denied')
  })

  it('returns the parsed receipt for members', async () => {
    const out = await handler(req({ base64_image: 'AAAA', profile_id: 'prof1', mime_type: 'image/png' }))
    expect(out).toEqual(parsed)
    const [b64, mime, refDate] = h.parse.mock.calls[0]
    expect(b64).toBe('AAAA')
    expect(mime).toBe('image/png')
    expect(refDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('defaults the mime type to image/jpeg', async () => {
    await handler(req({ base64_image: 'AAAA', profile_id: 'prof1' }))
    expect(h.parse.mock.calls[0][1]).toBe('image/jpeg')
  })

  it('computes the reference date in the profile timezone', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2025-03-10T03:30:00Z')) // still Mar 9 in Chicago
      await handler(req({ base64_image: 'AAAA', profile_id: 'prof1' }))
      expect(h.parse.mock.calls[0][2]).toBe('2025-03-09')
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to a UTC date for invalid timezones', async () => {
    h.admin.seed('profiles', 'prof1', { members: ['u1'], timezone: 'Not/AZone' })
    await handler(req({ base64_image: 'AAAA', profile_id: 'prof1' }))
    expect(h.parse.mock.calls[0][2]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('wraps parser failures in an internal HttpsError that carries the cause', async () => {
    h.parse.mockRejectedValue(new Error('model overloaded'))
    await expect(handler(req({ base64_image: 'x', profile_id: 'prof1' }))).rejects.toMatchObject({
      code: 'internal',
      message: expect.stringContaining('model overloaded'),
    })
  })
})
