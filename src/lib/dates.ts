/**
 * Formats a Date as a local YYYY-MM-DD string suitable for <input type="date">.
 */
export function formatLocalDateInput(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Parses a YYYY-MM-DD string from <input type="date"> as local noon so it
 * stays on the same calendar day regardless of UTC offset or DST transitions.
 */
export function parseLocalDateInput(dateStr: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (match) {
    const [, year, month, day] = match
    return new Date(Number(year), Number(month) - 1, Number(day), 12, 0, 0)
  }
  return new Date(dateStr)
}
