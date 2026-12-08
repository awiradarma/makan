import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const generateContent = vi.fn()
const getGenerativeModel = vi.fn(() => ({ generateContent }))
vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: vi.fn(function () {
    return { getGenerativeModel }
  }),
}))

import { parseReceiptFromText, parseReceiptFromImage } from '../../functions/src/parser'

const receipt = {
  restaurant_name: 'Warung Bu Ani',
  restaurant_address: 'Jl. Melati 3, Bandung',
  restaurant_tags: ['Indonesian'],
  date: '2025-03-10',
  items: [{ name: 'Nasi Goreng', price: 25000, tags: ['spicy'] }],
  total_amount: 25000,
  currency: 'IDR',
}
const respond = (text: string) => generateContent.mockResolvedValue({ response: { text: () => text } })

beforeEach(() => {
  process.env.GEMINI_API_KEY = 'test-key'
  generateContent.mockReset()
  getGenerativeModel.mockClear()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  delete process.env.GEMINI_API_KEY
})

describe('parseReceiptFromText', () => {
  it('returns the parsed JSON receipt', async () => {
    respond(JSON.stringify(receipt))
    expect(await parseReceiptFromText('some receipt', '2025-03-10')).toEqual(receipt)
  })

  it('uses the gemini-2.5-flash model', async () => {
    respond(JSON.stringify(receipt))
    await parseReceiptFromText('x', '2025-03-10')
    expect(getGenerativeModel).toHaveBeenCalledWith({ model: 'gemini-2.5-flash' })
  })

  it('includes the reference date and receipt text in the prompt', async () => {
    respond(JSON.stringify(receipt))
    await parseReceiptFromText('Total Rp 25.000 from GrabFood', '2025-03-10')
    const prompt = generateContent.mock.calls[0][0] as string
    expect(prompt).toContain('Reference date (today): 2025-03-10')
    expect(prompt).toContain('Total Rp 25.000 from GrabFood')
    expect(prompt).toContain('Return ONLY valid JSON')
  })

  it('strips ```json fences from the model output', async () => {
    respond('```json\n' + JSON.stringify(receipt) + '\n```')
    expect(await parseReceiptFromText('x', '2025-03-10')).toEqual(receipt)
  })

  it('tolerates leading/trailing whitespace around a fenced block', async () => {
    respond('  ```json\n' + JSON.stringify(receipt) + '\n```  ')
    expect(await parseReceiptFromText('x', '2025-03-10')).toEqual(receipt)
  })

  // Known defect: the fence regex is /^```json?\n?/ which requires "jso", so a bare ``` fence is not stripped.
  it.fails('strips bare ``` fences (without a language tag)', async () => {
    respond('```\n' + JSON.stringify(receipt) + '\n```')
    expect(await parseReceiptFromText('x', '2025-03-10')).toEqual(receipt)
  })

  it('throws a friendly error when the model returns invalid JSON', async () => {
    respond('Sorry, I cannot parse that.')
    await expect(parseReceiptFromText('x', '2025-03-10')).rejects.toThrow(
      'Failed to extract structured data from receipt'
    )
  })

  it('throws when GEMINI_API_KEY is not configured', async () => {
    delete process.env.GEMINI_API_KEY
    await expect(parseReceiptFromText('x', '2025-03-10')).rejects.toThrow('GEMINI_API_KEY not set')
    expect(generateContent).not.toHaveBeenCalled()
  })

  it('propagates upstream API failures', async () => {
    generateContent.mockRejectedValue(new Error('quota exceeded'))
    await expect(parseReceiptFromText('x', '2025-03-10')).rejects.toThrow('quota exceeded')
  })

  it('does not validate the shape of the parsed JSON (characterization)', async () => {
    respond('{"unexpected": true}')
    await expect(parseReceiptFromText('x', '2025-03-10')).resolves.toEqual({ unexpected: true })
  })
})

describe('parseReceiptFromImage', () => {
  it('sends prompt + inline image data with the given mime type', async () => {
    respond(JSON.stringify(receipt))
    const out = await parseReceiptFromImage('BASE64DATA', 'image/png', '2025-03-10')
    expect(out).toEqual(receipt)
    const [parts] = generateContent.mock.calls[0]
    expect(parts[0]).toContain('Reference date (today): 2025-03-10')
    expect(parts[1]).toEqual({ inlineData: { data: 'BASE64DATA', mimeType: 'image/png' } })
  })

  it('defaults the mime type to image/jpeg when empty', async () => {
    respond(JSON.stringify(receipt))
    await parseReceiptFromImage('B64', '', '2025-03-10')
    expect(generateContent.mock.calls[0][0][1].inlineData.mimeType).toBe('image/jpeg')
  })

  it('strips code fences and reports image-specific errors', async () => {
    respond('```json\n' + JSON.stringify(receipt) + '\n```')
    expect(await parseReceiptFromImage('B64', 'image/jpeg', '2025-03-10')).toEqual(receipt)

    respond('garbage')
    await expect(parseReceiptFromImage('B64', 'image/jpeg', '2025-03-10')).rejects.toThrow(
      'Failed to extract structured data from receipt image'
    )
  })
})
