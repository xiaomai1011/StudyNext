export const UNIPUS_RESTORE_JWT_MARGIN_MS = 30_000

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

export function isUnipusJwt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 24_000 && JWT.test(value)
}

export function readUnipusRefreshToken(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 24_000 &&
    !/\s/.test(value)
    ? value
    : null
}

export function unipusTokenExpiry(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const numeric = Number(value)
  if (numeric > 0 && Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function earlierUnipusExpiry(first: number | null, second: number | null): number | null {
  return first === null || second === null ? (first ?? second) : Math.min(first, second)
}
