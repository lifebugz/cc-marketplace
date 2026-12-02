import { describe, expect, test } from 'claude-code/testing'

import { TTL_MS } from '../hooks/money'
import { expiresAt, judge, replay, schedule } from '../hooks/plan'
import type { Gap, Settings } from '../hooks/plan'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const START = 1_000_000_000_000

const SETTINGS: Settings = {
  isEnabled: true,
  leadMinutes: 5,
  windowHours: 12,
  waitsForIdleCompaction: false,
}

const GAP: Gap = {
  ttl: '1h',
  lastRequestAt: START,
  lastWarmAt: START,
  refreshes: 0,
  cap: 36,
  coldExtraUsd: 2.5,
  retryAt: 0,
}

describe('the refresh schedule', () => {
  test('plans 12 refreshes 55 minutes apart in a 12 hour window', () => {
    const times = schedule(GAP, SETTINGS)
    expect(times).toHaveLength(12)
    expect(times.map(at => (at - START) / MINUTE)).toEqual(
      Array.from({ length: 12 }, (_, index) => 55 * (index + 1)),
    )
    expect((times.at(-1) ?? 0) + TTL_MS['1h']).toBe(START + 12 * HOUR)
  })

  test('stops at the cap on a small conversation', () => {
    const small = { ...GAP, cap: 3 }
    expect(schedule(small, SETTINGS)).toHaveLength(3)
    expect(judge({ ...small, refreshes: 3 }, SETTINGS, START + MINUTE)).toEqual(
      {
        kind: 'stop',
        reason: 'cap',
      },
    )
  })

  test('plans nothing when a cold return would cost under a cent', () => {
    const tiny = { ...GAP, coldExtraUsd: 0.009 }
    expect(schedule(tiny, SETTINGS)).toEqual([])
    expect(judge(tiny, SETTINGS, START)).toEqual({
      kind: 'stop',
      reason: 'small',
    })
  })

  test('plans nothing when the window ends before the cache does', () => {
    const short = { ...SETTINGS, windowHours: 0.2 }
    expect(schedule(GAP, short)).toEqual([])
    expect(judge(GAP, short, START)).toEqual({ kind: 'stop', reason: 'window' })
  })

  test('holds the lead to one minute on a 5 minute cache', () => {
    const short: Gap = { ...GAP, ttl: '5m' }
    expect(schedule(short, SETTINGS)[0]).toBe(START + 4 * MINUTE)
  })

  test('lets idle compaction go first before the first refresh only', () => {
    const settings = {
      ...SETTINGS,
      leadMinutes: 30,
      waitsForIdleCompaction: true,
    }
    const times = schedule(GAP, settings)
    expect(times[0]).toBe(START + 54.5 * MINUTE)
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBe(30 * MINUTE)
  })
})

describe('the verdict at one moment', () => {
  test('waits, then refreshes when the lead time is reached', () => {
    expect(judge(GAP, SETTINGS, START + 54 * MINUTE)).toEqual({
      kind: 'wait',
      at: START + 55 * MINUTE,
    })
    expect(judge(GAP, SETTINGS, START + 55 * MINUTE)).toEqual({
      kind: 'refresh',
    })
  })

  test('sends no refresh from a late timer', () => {
    const late = expiresAt(GAP) - 30 * 1000
    expect(judge(GAP, SETTINGS, late - 1)).toEqual({ kind: 'refresh' })
    expect(judge(GAP, SETTINGS, late)).toEqual({
      kind: 'stop',
      reason: 'expired',
    })
    expect(judge(GAP, SETTINGS, START + 3 * HOUR)).toEqual({
      kind: 'stop',
      reason: 'expired',
    })
  })

  test('answers off while warm when refreshing is off, and expired after', () => {
    const off = { ...SETTINGS, isEnabled: false }
    expect(judge(GAP, off, START + 55 * MINUTE)).toEqual({ kind: 'off' })
    expect(judge(GAP, off, START + 61 * MINUTE)).toEqual({
      kind: 'stop',
      reason: 'expired',
    })
  })

  test('stays stopped after a miss', () => {
    const missed: Gap = { ...GAP, halt: 'miss' }
    expect(judge(missed, SETTINGS, START + 55 * MINUTE)).toEqual({
      kind: 'stop',
      reason: 'miss',
    })
    expect(schedule(missed, SETTINGS)).toEqual([])
  })
})

describe('what refreshing would have done for a gap', () => {
  test('counts the refreshes before the return and finds the cache warm', () => {
    expect(replay(GAP, SETTINGS, START + 2.5 * HOUR)).toEqual({
      refreshes: 2,
      isWarmAtReturn: true,
    })
  })

  test('finds the cache cold for a return after the window', () => {
    expect(replay(GAP, SETTINGS, START + 13 * HOUR)).toEqual({
      refreshes: 12,
      isWarmAtReturn: false,
    })
  })

  test('replays as if refreshing were on', () => {
    const off = { ...SETTINGS, isEnabled: false }
    expect(replay(GAP, off, START + 2 * HOUR).refreshes).toBe(2)
  })
})
