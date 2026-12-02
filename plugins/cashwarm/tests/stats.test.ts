import { describe, expect, test } from 'claude-code/testing'

import {
  NO_GAP,
  NO_TOTALS,
  dailyNet,
  dayOf,
  isExpired,
  isWarmRead,
  netOf,
  outcomeOf,
  sessionStatsOf,
  since,
  totalsFrom,
  totalsOf,
} from '../hooks/stats'
import type { ReturnFacts } from '../hooks/stats'
import type { GapRecord } from '../types'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOON = Date.UTC(2026, 10, 20, 12)

const RETURN: ReturnFacts = {
  elapsedMs: 2 * HOUR,
  ttlMs: HOUR,
  prefixTokens: 100_000,
  readTokens: 100_000,
  wasExpectedWarm: true,
}

function gap(fields: Partial<GapRecord>): GapRecord {
  return { ...NO_GAP, at: NOON, ...fields }
}

describe('how a return is judged', () => {
  test('counts a read of 90% of the prefix as warm, and less as cold', () => {
    expect(isWarmRead(90_000, 100_000)).toBe(true)
    expect(isWarmRead(89_999, 100_000)).toBe(false)
    expect(isWarmRead(0, 0)).toBe(false)
  })

  test('calls a return inside the TTL early, whatever it read', () => {
    expect(outcomeOf({ ...RETURN, elapsedMs: HOUR })).toBe('early')
    expect(outcomeOf({ ...RETURN, elapsedMs: HOUR, readTokens: 0 })).toBe(
      'early',
    )
  })

  test('calls a warm return after the TTL paid', () => {
    expect(outcomeOf(RETURN)).toBe('paid')
  })

  test('tells a cold return in time from one after refreshing stopped', () => {
    expect(outcomeOf({ ...RETURN, readTokens: 60_000 })).toBe('cold')
    expect(
      outcomeOf({ ...RETURN, readTokens: 0, wasExpectedWarm: false }),
    ).toBe('none')
  })
})

describe('the totals', () => {
  const gaps = [
    gap({ outcome: 'paid', refreshes: 2, spentUsd: 0.14, savedUsd: 2.5 }),
    gap({ outcome: 'early', refreshes: 1, spentUsd: 0.07 }),
    gap({ outcome: 'none', refreshes: 12, spentUsd: 0.84 }),
    gap({ outcome: 'open', refreshes: 1, spentUsd: 0.07 }),
    gap({
      outcome: 'none',
      refreshes: 2,
      misses: 1,
      spentUsd: 0.6,
      missUsd: 0.53,
    }),
    gap({ outcome: 'cold', refreshes: 1, spentUsd: 0.07 }),
    gap({ outcome: 'off', offExtraUsd: 2.5, offNetUsd: 2.36 }),
  ]

  test('split the money spent by what became of each gap', () => {
    const totals = totalsOf(gaps)
    expect(totals.refreshes).toBe(19)
    expect(totals.misses).toBe(1)
    expect(totals.paidUsd).toBe(0.14)
    expect(totals.earlyUsd).toBe(0.07)
    expect(Math.round(totals.noReturnUsd * 100)).toBe(84 + 7 + 7)
    expect(Math.round(totals.missUsd * 100)).toBe(53 + 7)
    expect(Math.round(totals.spentUsd * 100)).toBe(
      Math.round(
        (totals.paidUsd +
          totals.earlyUsd +
          totals.noReturnUsd +
          totals.missUsd) *
          100,
      ),
    )
  })

  test('keep what refreshing off would have made out of the real net', () => {
    const totals = totalsOf(gaps)
    expect(totals.offCount).toBe(1)
    expect(totals.offExtraUsd).toBe(2.5)
    expect(totals.offNetUsd).toBe(2.36)
    expect(Math.round(netOf(totals) * 100)).toBe(250 - 179)
  })

  test('show a loss as a negative net', () => {
    const lost = totalsOf([gap({ refreshes: 2, spentUsd: 0.14 })])
    expect(netOf(lost)).toBe(-0.14)
  })

  test('are zero for no gaps', () => {
    expect(totalsOf([])).toEqual(NO_TOTALS)
  })
})

describe('time ranges', () => {
  test('keep the gaps from a moment on', () => {
    const gaps = [gap({ at: NOON - 8 * DAY }), gap({ at: NOON - 6 * DAY })]
    expect(since(gaps, NOON - 7 * DAY)).toHaveLength(1)
  })

  test('name a day by the local clock', () => {
    expect(dayOf(Date.UTC(2026, 10, 20, 23, 30), 0)).toBe('2026-11-20')
    expect(dayOf(Date.UTC(2026, 10, 20, 23, 30), 60)).toBe('2026-11-21')
    expect(dayOf(Date.UTC(2026, 10, 20, 0, 30), -60)).toBe('2026-11-19')
  })

  test('give one net per day, oldest first, zero on a quiet day', () => {
    const gaps = [
      gap({ at: NOON - DAY, outcome: 'none', spentUsd: 0.5 }),
      gap({ at: NOON, outcome: 'paid', spentUsd: 0.25, savedUsd: 2 }),
    ]
    expect(dailyNet(gaps, NOON, 0, 3)).toEqual([
      { day: '2026-11-18', netUsd: 0 },
      { day: '2026-11-19', netUsd: -0.5 },
      { day: '2026-11-20', netUsd: 1.75 },
    ])
  })

  test('mark a session untouched for over 90 days as expired', () => {
    const stats = { version: 1 as const, updatedAt: NOON, gaps: [] }
    expect(isExpired(stats, NOON + 90 * DAY)).toBe(false)
    expect(isExpired(stats, NOON + 90 * DAY + 1)).toBe(true)
  })
})

describe('what the store holds', () => {
  test('is read back when it has the stored shape', () => {
    const stored = { version: 1, updatedAt: NOON, gaps: [gap({})] }
    expect(sessionStatsOf(stored)).toEqual(stored)
  })

  test('is refused when a field is missing or of another kind', () => {
    expect(sessionStatsOf(undefined)).toBeUndefined()
    expect(
      sessionStatsOf({ version: 2, updatedAt: NOON, gaps: [] }),
    ).toBeUndefined()
    expect(
      sessionStatsOf({
        version: 1,
        updatedAt: NOON,
        gaps: [{ ...gap({}), spentUsd: 'much' }],
      }),
    ).toBeUndefined()
    expect(totalsFrom({ ...NO_TOTALS, spentUsd: null })).toBeUndefined()
  })

  test('reads archived totals back', () => {
    const archived = { ...NO_TOTALS, spentUsd: 3, savedUsd: 9 }
    expect(totalsFrom(archived)).toEqual(archived)
  })
})
