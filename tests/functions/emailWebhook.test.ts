import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as crypto from 'crypto'
import { createAdminFake, FakeTimestamp, SERVER_TS } from '../helpers/adminFake'

const h = vi.hoisted(() => ({ admin: null as any, parse: null as any }))

vi.mock('firebase-functions/v2/https', () => ({
  // return the raw handler so tests can call it directly
  onRequest: (_opts: unknown, handler: unknown) => handler,
}))
vi.mock('firebase-admin', () => ({
  get firestore() {
    return h.admin.firestore
  },
}))
vi.mock('../../functions/src/parser', () => ({
  parseReceiptFromText: (...a: unknown[]) => h.parse(...a),
}))

import { emailWebhook } from '../../functions/src/emailWebhook'

const handler = emailWebhook as unknown as (req: any, res: any) => Promise<void>

const parsedReceipt = {
  restaurant_name: 'Warung Bu Ani',
  restaurant_address: 'Jl. Melati 3, Bandung',
  restaurant_tags: ['Indonesian'],
  date: '2025-03-10',
  items: [{ name: 'Nasi Goreng', price: 25000, tags: ['spicy'] }],
  total_amount: 25000,
  currency: 'IDR',
}

function makeRes() {
  const res: any = { statusCode: 0, body: undefined }
  res.status = vi.fn((c: number) => {
    res.statusCode = c
    return res
  })
  res.send = vi.fn((b: unknown) => {
    res.body = b
    return res
  })
  return res
}

const baseBody = (over: Record<string, unknown> = {}) => ({
  to: 'family-abc123@inbound.example.com',
  from: 'no-reply@grab.com',
  subject: 'Your GrabFood receipt',
  text: 'Total Rp 25.000',
  messageId: '<msg-1@grab.com>',
  ...over,
})
const post = (body: unknown, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) => ({
  method: 'POST',
  headers,
  body,
  rawBody: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
  ...extra,
})

beforeEach(() => {
  h.admin = createAdminFake()
  ;(h.admin.firestore as any).Timestamp = FakeTimestamp
  h.parse = vi.fn().mockResolvedValue({ ...parsedReceipt })
  h.admin.seed('profiles', 'prof1', { inbound_token: 'family-abc123', timezone: 'Asia/Jakarta', members: ['u1'] })
  delete process.env.FORWARD_EMAIL_WEBHOOK_SECRET
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('emailWebhook: request validation', () => {
  it('rejects non-POST methods with 405', async () => {
    const res = makeRes()
    await handler({ method: 'GET', headers: {}, body: {} }, res)
    expect(res.statusCode).toBe(405)
    expect(h.parse).not.toHaveBeenCalled()
  })

  it('rejects a missing/invalid body with 400', async () => {
    const res = makeRes()
    await handler(post(undefined as any), res)
    expect(res.statusCode).toBe(400)
  })

  it('rejects emails without a recipient with 400', async () => {
    const res = makeRes()
    await handler(post(baseBody({ to: undefined })), res)
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatch(/missing recipient/i)
  })

  it('rejects recipients from which no token can be extracted', async () => {
    const res = makeRes()
    await handler(post(baseBody({ to: 'not-an-email' })), res)
    expect(res.statusCode).toBe(400)
    expect(res.body).toBe('Invalid recipient')
  })

  it('returns 404 when no profile owns the token', async () => {
    const res = makeRes()
    await handler(post(baseBody({ to: 'unknown-token@inbound.example.com' })), res)
    expect(res.statusCode).toBe(404)
    expect(h.parse).not.toHaveBeenCalled()
    expect(h.admin.all('orders')).toHaveLength(0)
  })
})

describe('emailWebhook: signature verification', () => {
  const secret = 's3cret'
  const sign = (raw: Buffer) => crypto.createHmac('sha256', secret).update(raw).digest('hex')

  it('accepts a valid HMAC signature', async () => {
    process.env.FORWARD_EMAIL_WEBHOOK_SECRET = secret
    const req = post(baseBody())
    req.headers = { 'x-webhook-signature': sign(req.rawBody) }
    const res = makeRes()
    await handler(req, res)
    expect(res.statusCode).toBe(200)
    expect(h.admin.all('orders')).toHaveLength(1)
  })

  it('rejects an invalid signature with 401 and stores nothing', async () => {
    process.env.FORWARD_EMAIL_WEBHOOK_SECRET = secret
    const req = post(baseBody(), { 'x-webhook-signature': 'deadbeef' })
    const res = makeRes()
    await handler(req, res)
    expect(res.statusCode).toBe(401)
    expect(h.admin.all('orders')).toHaveLength(0)
    expect(h.parse).not.toHaveBeenCalled()
  })

  it('rejects a signed request whose raw body was tampered with', async () => {
    process.env.FORWARD_EMAIL_WEBHOOK_SECRET = secret
    const req = post(baseBody())
    req.headers = { 'x-webhook-signature': sign(Buffer.from('something else')) }
    const res = makeRes()
    await handler(req, res)
    expect(res.statusCode).toBe(401)
  })

  it('returns 400 when a signature is supplied but rawBody is unavailable', async () => {
    process.env.FORWARD_EMAIL_WEBHOOK_SECRET = secret
    const req = post(baseBody(), { 'x-webhook-signature': 'abc' }, { rawBody: undefined })
    const res = makeRes()
    await handler(req, res)
    expect(res.statusCode).toBe(400)
  })

  it('skips verification when no secret is configured (characterization)', async () => {
    const res = makeRes()
    await handler(post(baseBody(), { 'x-webhook-signature': 'whatever' }), res)
    expect(res.statusCode).toBe(200)
  })

  it('rejects unsigned requests with 401 when a secret is configured', async () => {
    process.env.FORWARD_EMAIL_WEBHOOK_SECRET = secret
    const res = makeRes()
    await handler(post(baseBody()), res)
    expect(res.statusCode).toBe(401)
    expect(h.admin.all('orders')).toHaveLength(0)
    expect(h.parse).not.toHaveBeenCalled()
  })
})

describe('emailWebhook: successful ingestion', () => {
  it('creates a pending_review order with email metadata and parsed fields', async () => {
    const res = makeRes()
    await handler(post(baseBody()), res)

    expect(res.statusCode).toBe(200)
    const [order] = h.admin.all('orders')
    expect(order).toMatchObject({
      profile_id: 'prof1',
      restaurant_name: 'Warung Bu Ani',
      restaurant_address: 'Jl. Melati 3, Bandung',
      order_type: 'Email',
      image_url: null,
      total_amount: 25000,
      currency: 'IDR',
      status: 'pending_review',
      email_metadata: {
        from: 'no-reply@grab.com',
        subject: 'Your GrabFood receipt',
        message_id: '<msg-1@grab.com>',
      },
    })
    expect(order.items).toEqual(parsedReceipt.items)
    expect(order.created_at).toBe(SERVER_TS)
    expect((order.ordered_at as FakeTimestamp).toDate().toISOString().slice(0, 10)).toBe('2025-03-10')
  })

  it('falls back to "now" when the parser returns no date', async () => {
    h.parse.mockResolvedValue({ ...parsedReceipt, date: '' })
    const before = Date.now()
    await handler(post(baseBody()), makeRes())
    const [order] = h.admin.all('orders')
    expect((order.ordered_at as FakeTimestamp).ms).toBeGreaterThanOrEqual(before)
  })

  it('passes the profile-local date and email text to the parser', async () => {
    await handler(post(baseBody({ text: 'hello receipt' })), makeRes())
    const [text, referenceDate] = h.parse.mock.calls[0]
    expect(text).toBe('hello receipt')
    expect(referenceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('falls back to the html body when no text body exists', async () => {
    await handler(post(baseBody({ text: undefined, html: '<p>receipt</p>' })), makeRes())
    expect(h.parse.mock.calls[0][0]).toBe('<p>receipt</p>')
  })

  it('survives an invalid profile timezone', async () => {
    h.admin.seed('profiles', 'prof1', { inbound_token: 'family-abc123', timezone: 'Not/AZone', members: ['u1'] })
    const res = makeRes()
    await handler(post(baseBody()), res)
    expect(res.statusCode).toBe(200)
    expect(h.parse.mock.calls[0][1]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('creates the restaurant on first sight', async () => {
    await handler(post(baseBody()), makeRes())
    const rest = h.admin.get('restaurants', 'prof1_warung bu ani')
    expect(rest).toMatchObject({
      profile_id: 'prof1',
      name: 'Warung Bu Ani',
      address: 'Jl. Melati 3, Bandung',
      is_disliked: false,
      order_count: 1,
    })
  })

  it('increments order_count and keeps a known address for an existing restaurant', async () => {
    h.admin.seed('restaurants', 'prof1_warung bu ani', {
      profile_id: 'prof1',
      name: 'Warung Bu Ani',
      address: 'Old address',
      order_count: 4,
      tags: ['curated'],
    })
    h.parse.mockResolvedValue({ ...parsedReceipt, restaurant_address: null })
    await handler(post(baseBody()), makeRes())
    const rest = h.admin.get('restaurants', 'prof1_warung bu ani')!
    expect(rest.order_count).toBe(5)
    expect(rest.address).toBe('Old address')
    expect(rest.tags).toEqual(['curated'])
  })

  it('matches restaurants case-insensitively and trims names', async () => {
    h.parse.mockResolvedValue({ ...parsedReceipt, restaurant_name: '  WARUNG BU ANI ' })
    h.admin.seed('restaurants', 'prof1_warung bu ani', { profile_id: 'prof1', name: 'Warung Bu Ani', order_count: 1 })
    await handler(post(baseBody()), makeRes())
    expect(h.admin.all('restaurants')).toHaveLength(1)
    expect(h.admin.get('restaurants', 'prof1_warung bu ani')!.order_count).toBe(2)
  })

  it('records the message id in processed_emails for idempotency', async () => {
    await handler(post(baseBody()), makeRes())
    const [order] = h.admin.all('orders')
    expect(h.admin.get('processed_emails', '<msg-1@grab.com>')).toMatchObject({
      order_id: order.id,
      profile_id: 'prof1',
    })
  })

  it('does not write processed_emails when there is no message id', async () => {
    await handler(post(baseBody({ messageId: undefined })), makeRes())
    expect(h.admin.all('processed_emails')).toHaveLength(0)
    expect(h.admin.all('orders')).toHaveLength(1)
  })
})

describe('emailWebhook: duplicates', () => {
  it('acknowledges a duplicate message id without parsing or storing again', async () => {
    await handler(post(baseBody()), makeRes())
    const res = makeRes()
    await handler(post(baseBody()), res)
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('OK (Duplicate)')
    expect(h.parse).toHaveBeenCalledTimes(1)
    expect(h.admin.all('orders')).toHaveLength(1)
    expect(h.admin.get('restaurants', 'prof1_warung bu ani')!.order_count).toBe(1)
  })

  it('reads the message id from nested headers when not at top level', async () => {
    const body = baseBody({ messageId: undefined, headers: { 'message-id': '<nested@x>' } })
    await handler(post(body), makeRes())
    expect(h.admin.get('processed_emails', '<nested@x>')).toBeDefined()
  })
})

describe('emailWebhook: recipient/payload shapes', () => {
  it('extracts the token from "Name <token@domain>" and lowercases it', async () => {
    const res = makeRes()
    await handler(post(baseBody({ to: 'My Family <FAMILY-ABC123@inbound.example.com>' })), res)
    expect(res.statusCode).toBe(200)
  })

  it('understands mailparser-style address objects', async () => {
    const to = { value: [{ address: 'family-abc123@inbound.example.com' }] }
    const res = makeRes()
    await handler(post(baseBody({ to })), res)
    expect(res.statusCode).toBe(200)
  })

  it('reads recipient, sender and subject from nested headers', async () => {
    const body = {
      headers: { to: 'family-abc123@inbound.example.com', from: 'a@b.c', subject: 'Hi' },
      text: 'x',
      messageId: 'm1',
    }
    const res = makeRes()
    await handler(post(body), res)
    expect(res.statusCode).toBe(200)
    expect(h.admin.all('orders')[0].email_metadata).toMatchObject({ from: 'a@b.c', subject: 'Hi' })
  })
})

describe('emailWebhook: failures', () => {
  it('returns 500 and stores nothing when the parser fails', async () => {
    h.parse.mockRejectedValue(new Error('gemini down'))
    const res = makeRes()
    await handler(post(baseBody()), res)
    expect(res.statusCode).toBe(500)
    expect(h.admin.all('orders')).toHaveLength(0)
    expect(h.admin.all('processed_emails')).toHaveLength(0)
  })

  it('allows a retry after a failed attempt (message not marked processed)', async () => {
    h.parse.mockRejectedValueOnce(new Error('transient'))
    await handler(post(baseBody()), makeRes())
    const res = makeRes()
    await handler(post(baseBody()), res)
    expect(res.statusCode).toBe(200)
    expect(h.admin.all('orders')).toHaveLength(1)
  })
})

describe('emailWebhook: tags & date monotonicity', () => {
  it('persists Gemini-extracted restaurant_tags on new restaurants', async () => {
    await handler(post(baseBody()), makeRes())
    expect(h.admin.get('restaurants', 'prof1_warung bu ani')!.tags).toEqual(['Indonesian'])
  })

  it('does not move last_ordered_at backwards for an older forwarded receipt', async () => {
    h.admin.seed('restaurants', 'prof1_warung bu ani', {
      profile_id: 'prof1',
      name: 'Warung Bu Ani',
      order_count: 1,
      last_ordered_at: FakeTimestamp.fromDate(new Date('2025-09-01T00:00:00Z')),
    })
    await handler(post(baseBody()), makeRes()) // receipt dated 2025-03-10
    const rest = h.admin.get('restaurants', 'prof1_warung bu ani')!
    expect((rest.last_ordered_at as FakeTimestamp).toDate().toISOString()).toBe('2025-09-01T00:00:00.000Z')
  })

  it('sanitizes "/" in restaurant names when building the restaurant doc key', async () => {
    h.parse.mockResolvedValue({ ...parsedReceipt, restaurant_name: 'Cafe A/B' })
    const res = makeRes()
    await handler(post(baseBody()), res)
    expect(res.statusCode).toBe(200)
    expect(h.admin.get('restaurants', 'prof1_cafe a_b')).toMatchObject({
      profile_id: 'prof1',
      name: 'Cafe A/B',
      order_count: 1,
    })
  })
})
