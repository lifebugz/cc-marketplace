import type { GapRecord, Outcome } from '../types'

export interface SessionStats {
  readonly version: 1
  readonly updatedAt: number
  readonly gaps: readonly GapRecord[]
}

export interface Totals {
  readonly refreshes: number
  readonly misses: number
  readonly spentUsd: number
  readonly savedUsd: number
  readonly savedTokens: number
  readonly refreshTokens: number
  readonly ledgerUsd: number
  readonly paidUsd: number
  readonly noReturnUsd: number
  readonly earlyUsd: number
  readonly missUsd: number
  readonly warmReturns: number
  readonly noReturnRefreshes: number
  readonly offCount: number
  readonly offExtraUsd: number
  readonly offRefreshes: number
  readonly offCostUsd: number
  readonly offNetUsd: number
}

export interface ReturnFacts {
  readonly elapsedMs: number
  readonly ttlMs: number
  readonly prefixTokens: number
  readonly readTokens: number
  readonly wasExpectedWarm: boolean
}

export interface DayNet {
  readonly day: string
  readonly netUsd: number
}

export const WARM_SHARE = 0.9
export const SESSION_KEY_PREFIX = 's:'
export const ARCHIVE_KEY = 'archive'
export const KEEP_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

export const NO_GAP: GapRecord = {
  startedAt: 0,
  at: 0,
  outcome: 'open',
  refreshes: 0,
  misses: 0,
  spentUsd: 0,
  missUsd: 0,
  savedUsd: 0,
  savedTokens: 0,
  refreshTokens: 0,
  ledgerUsd: 0,
  offExtraUsd: 0,
  offRefreshes: 0,
  offCostUsd: 0,
  offNetUsd: 0,
}

export const NO_TOTALS: Totals = {
  refreshes: 0,
  misses: 0,
  spentUsd: 0,
  savedUsd: 0,
  savedTokens: 0,
  refreshTokens: 0,
  ledgerUsd: 0,
  paidUsd: 0,
  noReturnUsd: 0,
  earlyUsd: 0,
  missUsd: 0,
  warmReturns: 0,
  noReturnRefreshes: 0,
  offCount: 0,
  offExtraUsd: 0,
  offRefreshes: 0,
  offCostUsd: 0,
  offNetUsd: 0,
}

export function isWarmRead(readTokens: number, prefixTokens: number): boolean {
  return prefixTokens > 0 && readTokens >= WARM_SHARE * prefixTokens
}

export function outcomeOf(facts: ReturnFacts): Outcome {
  if (facts.elapsedMs <= facts.ttlMs) {
    return 'early'
  }
  if (isWarmRead(facts.readTokens, facts.prefixTokens)) {
    return 'paid'
  }
  return facts.wasExpectedWarm ? 'cold' : 'none'
}

function spendOf(gap: GapRecord): Partial<Totals> {
  const kept = gap.spentUsd - gap.missUsd
  if (gap.outcome === 'paid') {
    return { paidUsd: kept, missUsd: gap.missUsd, warmReturns: 1 }
  }
  if (gap.outcome === 'early') {
    return { earlyUsd: kept, missUsd: gap.missUsd }
  }
  if (gap.outcome === 'cold') {
    return { missUsd: gap.spentUsd }
  }
  return {
    noReturnUsd: kept,
    missUsd: gap.missUsd,
    noReturnRefreshes: gap.refreshes - gap.misses,
  }
}

export function addTotals(a: Totals, b: Partial<Totals>): Totals {
  return {
    refreshes: a.refreshes + (b.refreshes ?? 0),
    misses: a.misses + (b.misses ?? 0),
    spentUsd: a.spentUsd + (b.spentUsd ?? 0),
    savedUsd: a.savedUsd + (b.savedUsd ?? 0),
    savedTokens: a.savedTokens + (b.savedTokens ?? 0),
    refreshTokens: a.refreshTokens + (b.refreshTokens ?? 0),
    ledgerUsd: a.ledgerUsd + (b.ledgerUsd ?? 0),
    paidUsd: a.paidUsd + (b.paidUsd ?? 0),
    noReturnUsd: a.noReturnUsd + (b.noReturnUsd ?? 0),
    earlyUsd: a.earlyUsd + (b.earlyUsd ?? 0),
    missUsd: a.missUsd + (b.missUsd ?? 0),
    warmReturns: a.warmReturns + (b.warmReturns ?? 0),
    noReturnRefreshes: a.noReturnRefreshes + (b.noReturnRefreshes ?? 0),
    offRefreshes: a.offRefreshes + (b.offRefreshes ?? 0),
    offCostUsd: a.offCostUsd + (b.offCostUsd ?? 0),
    offCount: a.offCount + (b.offCount ?? 0),
    offExtraUsd: a.offExtraUsd + (b.offExtraUsd ?? 0),
    offNetUsd: a.offNetUsd + (b.offNetUsd ?? 0),
  }
}

function totalsOfGap(gap: GapRecord): Partial<Totals> {
  return {
    refreshes: gap.refreshes,
    misses: gap.misses,
    spentUsd: gap.spentUsd,
    savedUsd: gap.savedUsd,
    savedTokens: gap.savedTokens,
    refreshTokens: gap.refreshTokens,
    ledgerUsd: gap.ledgerUsd,
    offCount: gap.outcome === 'off' ? 1 : 0,
    offExtraUsd: gap.offExtraUsd,
    offRefreshes: gap.offRefreshes,
    offCostUsd: gap.offCostUsd,
    offNetUsd: gap.offNetUsd,
    ...spendOf(gap),
  }
}

export function totalsOf(gaps: readonly GapRecord[]): Totals {
  return gaps.reduce<Totals>(
    (sum, gap) => addTotals(sum, totalsOfGap(gap)),
    NO_TOTALS,
  )
}

export function netOf(totals: Totals): number {
  return totals.savedUsd - totals.spentUsd
}

export function since(gaps: readonly GapRecord[], fromMs: number): GapRecord[] {
  return gaps.filter(gap => gap.at >= fromMs)
}

export function dayOf(atMs: number, utcOffsetMinutes: number): string {
  return new Date(atMs + utcOffsetMinutes * MINUTE_MS)
    .toISOString()
    .slice(0, 10)
}

export function dailyNet(
  gaps: readonly GapRecord[],
  now: number,
  utcOffsetMinutes: number,
  days: number,
): DayNet[] {
  return Array.from({ length: days }, (_, index) => {
    const day = dayOf(now - (days - 1 - index) * DAY_MS, utcOffsetMinutes)
    const ofDay = gaps.filter(gap => dayOf(gap.at, utcOffsetMinutes) === day)
    return { day, netUsd: netOf(totalsOf(ofDay)) }
  })
}

export function lastColdCauses(
  gaps: readonly GapRecord[],
): readonly string[] | null {
  const latest = gaps.reduce<GapRecord | undefined>(
    (found, gap) =>
      gap.outcome === 'cold' &&
      gap.causes !== undefined &&
      (found === undefined || gap.at > found.at)
        ? gap
        : found,
    undefined,
  )
  return latest?.causes ?? null
}

export function isExpired(stats: SessionStats, now: number): boolean {
  return stats.updatedAt < now - KEEP_DAYS * DAY_MS
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isOutcome(value: unknown): value is Outcome {
  return (
    value === 'open' ||
    value === 'paid' ||
    value === 'early' ||
    value === 'cold' ||
    value === 'none' ||
    value === 'off'
  )
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWordList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false
  }
  const items: readonly unknown[] = value
  return items.every(item => typeof item === 'string')
}

function isGapRecord(value: unknown): value is GapRecord {
  return (
    isRecord(value) &&
    isOutcome(value['outcome']) &&
    (value['causes'] === undefined || isWordList(value['causes'])) &&
    Object.keys(NO_GAP)
      .filter(key => key !== 'outcome')
      .every(key => isCount(value[key]))
  )
}

export function sessionStatsOf(stored: unknown): SessionStats | undefined {
  if (
    !isRecord(stored) ||
    stored['version'] !== 1 ||
    !isCount(stored['updatedAt']) ||
    !Array.isArray(stored['gaps'])
  ) {
    return undefined
  }
  const gaps: readonly unknown[] = stored['gaps']
  return gaps.every(isGapRecord)
    ? { version: 1, updatedAt: stored['updatedAt'], gaps }
    : undefined
}

export function totalsFrom(stored: unknown): Totals | undefined {
  if (!isRecord(stored)) {
    return undefined
  }
  const keys = Object.keys(NO_TOTALS)
  return keys.every(key => isCount(stored[key]))
    ? addTotals(NO_TOTALS, stored)
    : undefined
}
