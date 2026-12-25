interface LocaleSeparators {
  decimal: string
  group: string
}

const separatorCache = new Map<string, LocaleSeparators>()

function getLocaleSeparators(locale?: string): LocaleSeparators {
  const key = locale?.trim() || 'default'
  const cached = separatorCache.get(key)
  if (cached) return cached

  let decimal = '.'
  let group = ','
  try {
    const formatter = new Intl.NumberFormat(locale?.trim() || undefined)
    const parts = formatter.formatToParts(123456.5)
    decimal = parts.find((part) => part.type === 'decimal')?.value ?? decimal
    group = parts.find((part) => part.type === 'group')?.value ?? group
  } catch {
    // Fall back to standard dot/comma separators for unsupported locale tags.
  }

  const resolved = { decimal, group }
  separatorCache.set(key, resolved)
  return resolved
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isValidGroupedInteger(value: string, groupSep: string): boolean {
  const escaped = escapeRegExp(groupSep)
  const groupPattern =
    groupSep === ','
      ? new RegExp(`^\\d{1,3}(?:${escaped}\\d{2,3})*${escaped}\\d{3}$`)
      : new RegExp(`^\\d{1,3}(?:${escaped}\\d{3})+$`)
  return groupPattern.test(value)
}

function normalizeInput(raw: string): { sign: string; digits: string } | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '—' || trimmed === '–' || trimmed === '-') return null

  const normalized = trimmed
    .replaceAll('−', '-')
    .replace(/^[\p{Sc}%\s]+/u, '')
    .replace(/[\p{Sc}%\s]+$/u, '')
    .replace(/^([+-])\s*[\p{Sc}%\s]+/u, '$1')
  const compact = normalized.replace(/\s+/g, '')
  if (!compact) return null

  // Allow a single leading sign; reject internal signs, symbols, or any non-numeric text.
  const match = compact.match(/^([+-]?)(\d[\d.,]*|[.,]\d+)$/)
  if (!match) return null

  // Reject whitespace between arbitrary non-grouped digits like "10 20" or "2024 01".
  const signless = normalized.trim().replace(/^[+-]\s*/, '')
  if (/\d\s+\d/.test(signless)) {
    const groupsOnly = signless.split(/\s+/)
    const validSpacing = groupsOnly.every((part, index) => {
      if (index === 0) return /^\d{1,3}$/.test(part)
      if (index === groupsOnly.length - 1) return /^\d{3}(?:[.,]\d+)?$/.test(part)
      return /^\d{3}$/.test(part)
    })
    if (!validSpacing) return null
  }

  return { sign: match[1] ?? '', digits: match[2]! }
}

/**
 * Parses a localized or formatted table cell value into a finite number.
 * Returns `null` for non-numeric, empty, or ambiguous invalid values (e.g. "1.2.3").
 */
export function parseTableNumber(value: unknown, locale?: string): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (typeof value !== 'string') return null

  const parsed = normalizeInput(value)
  if (!parsed) return null

  const { sign, digits } = parsed
  const dots = (digits.match(/\./g) ?? []).length
  const commas = (digits.match(/,/g) ?? []).length
  let canonical: string

  if (dots === 0 && commas === 0) {
    canonical = digits
  } else if (dots > 0 && commas > 0) {
    const lastDot = digits.lastIndexOf('.')
    const lastComma = digits.lastIndexOf(',')
    const decimalSep = lastDot > lastComma ? '.' : ','
    const groupSep = decimalSep === '.' ? ',' : '.'
    const decimalIndex = Math.max(lastDot, lastComma)
    const decimalCount = decimalSep === '.' ? dots : commas
    const intPart = digits.slice(0, decimalIndex)
    const fracPart = digits.slice(decimalIndex + 1)
    if (
      decimalCount !== 1 ||
      !fracPart ||
      fracPart.includes(groupSep) ||
      !isValidGroupedInteger(intPart, groupSep)
    ) {
      return null
    }
    canonical = `${intPart.replaceAll(groupSep, '')}.${fracPart}`
  } else {
    const sep = dots > 0 ? '.' : ','
    const count = dots + commas
    if (count > 1) {
      if (!isValidGroupedInteger(digits, sep)) return null
      canonical = digits.replaceAll(sep, '')
    } else {
      const sepIndex = digits.indexOf(sep)
      const intPart = digits.slice(0, sepIndex)
      const fracPart = digits.slice(sepIndex + 1)
      if (!fracPart) return null

      if (fracPart.length !== 3 || !intPart || intPart === '0' || intPart.length > 3) {
        canonical = `${intPart || '0'}.${fracPart}`
      } else {
        const { decimal, group } = getLocaleSeparators(locale)
        if (sep === group && sep !== decimal) {
          canonical = `${intPart}${fracPart}`
        } else {
          canonical = `${intPart}.${fracPart}`
        }
      }
    }
  }

  const number = Number(`${sign}${canonical}`)
  if (!Number.isFinite(number)) return null
  return Object.is(number, -0) ? 0 : number
}
