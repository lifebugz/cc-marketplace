import { describe, expect, test } from 'claude-code/testing'

import { coldExtra, ratesFor } from '../hooks/money'
import type { Settings } from '../hooks/plan'
import { judge } from '../hooks/plan'
import type { MainResponse, RefreshResult } from '../hooks/track'
import {
  afterDemandRefresh,
  afterMain,
  afterRefresh,
  afterRewind,
  afterTurn,
  gapOf,
  refusalNow,
} from '../hooks/track'
import type { Track } from '../types'

import { HOUR, MINUTE, MODEL, PREFIX, START } from './world'

const ON: Settings = {
  isEnabled: true,
  leadMinutes: 5,
  windowHours: 12,
  waitsForIdleCompaction: false,
}
const OFF: Settings = { ...ON, isEnabled: false }
const SHORTER = 40_000
const FORK_WRITE = 100

function response(at: number, read: number, written: number): MainResponse {
  return {
    at,
    model: MODEL,
    tokens: { input: 2, output: 100, read, write5m: 0, write1h: written },
    ttl: '1h',
    causes: null,
  }
}

function refresh(startedAt: number, read: number): RefreshResult {
  return {
    startedAt,
    endedAt: startedAt + 1000,
    reply: 'answered',
    tokens: { input: 49, output: 4, read, write5m: FORK_WRITE, write1h: 0 },
    ledgerUsd: 0,
  }
}

function finishedTurn(settings: Settings): Track {
  return afterTurn(
    afterMain(undefined, response(START, PREFIX - 1000, 1000), settings).track,
  )
}

function secondTurn(settings: Settings): Track {
  return afterTurn(
    afterMain(
      finishedTurn(settings),
      response(START, PREFIX - 1000, 1000),
      settings,
    ).track,
  )
}

describe('after a rewind', () => {
  test('a refresh that reads the whole shorter conversation is warm, and gives its size', () => {
    const refreshed = afterRefresh(
      afterRewind(finishedTurn(ON)),
      refresh(START + 55 * MINUTE, SHORTER),
    )

    expect(refreshed.outcome).toBe('warm')
    expect(refreshed.track.prefixTokens).toBe(SHORTER + FORK_WRITE)
    expect(refreshed.track.forkPrefixTokens).toBe(SHORTER + FORK_WRITE)
    expect(refreshed.track.isPrefixStale).toBe(false)
  })

  test('without the rewind, the same refresh is a miss', () => {
    const refreshed = afterRefresh(
      finishedTurn(ON),
      refresh(START + 55 * MINUTE, SHORTER),
    )

    expect(refreshed.outcome).toBe('miss')
  })

  test('a cold return before any refresh is measured by its own size', () => {
    const settled = afterMain(
      afterRewind(finishedTurn(OFF)),
      response(START + 2 * HOUR, 0, SHORTER),
      OFF,
    )

    const sent = SHORTER + 2
    const rates = ratesFor(MODEL, sent)
    expect(settled.closed?.offExtraUsd).toBe(
      rates === undefined ? -1 : coldExtra(rates, sent, '1h'),
    )
  })
})

function stopOf(track: Track, settings: Settings, now: number): string {
  const gap = gapOf(track)
  const verdict =
    gap === undefined ? { kind: 'none' as const } : judge(gap, settings, now)
  return verdict.kind === 'stop' ? verdict.reason : verdict.kind
}

describe('a refresh on demand', () => {
  const idle = START + 10 * MINUTE

  test('is sent while the cache is warm', () => {
    expect(refusalNow(secondTurn(ON), idle, false)).toBe(null)
  })

  test('is sent though refreshing is off', () => {
    const track = secondTurn(OFF)

    expect(stopOf(track, OFF, idle)).toBe('off')
    expect(refusalNow(track, idle, false)).toBe(null)
  })

  test('is sent though the window has been reached', () => {
    const short: Settings = { ...ON, windowHours: 0.2 }
    const track = secondTurn(short)

    expect(stopOf(track, short, idle)).toBe('window')
    expect(refusalNow(track, idle, false)).toBe(null)
  })

  test('is sent though the cap has been reached', () => {
    const made = secondTurn(ON)
    const track: Track = { ...made, open: { ...made.open, refreshes: 1000 } }

    expect(stopOf(track, ON, idle)).toBe('cap')
    expect(refusalNow(track, idle, false)).toBe(null)
  })

  test('is sent for a conversation too small for the schedule', () => {
    const first = afterMain(undefined, response(START, 0, 500), ON).track
    const track = afterTurn(afterMain(first, response(START, 0, 500), ON).track)

    expect(stopOf(track, ON, idle)).toBe('small')
    expect(refusalNow(track, idle, false)).toBe(null)
  })

  test('is sent for a model with no list price, and counted as $0.00', () => {
    const unpriced = {
      ...response(START, PREFIX - 1000, 1000),
      model: 'claude-opus-9',
    }
    const first = afterMain(undefined, unpriced, ON).track
    const track = afterTurn(afterMain(first, unpriced, ON).track)
    const refreshed = afterRefresh(track, {
      ...refresh(idle, PREFIX),
      ledgerUsd: 0.02,
    })

    expect(stopOf(track, ON, idle)).toBe('no-price')
    expect(refusalNow(track, idle, false)).toBe(null)
    expect(refreshed.outcome).toBe('warm')
    expect(refreshed.usd).toBe(0)
    expect(refreshed.track.open.refreshes).toBe(1)
    expect(refreshed.track.open.ledgerUsd).toBe(0.02)
  })

  test('is sent after a failed refresh stopped the schedule, and a warm one starts it again', () => {
    const track: Track = { ...secondTurn(ON), halt: 'error', failures: 3 }
    const refreshed = afterRefresh(track, refresh(idle, PREFIX))

    expect(stopOf(track, ON, idle)).toBe('error')
    expect(refusalNow(track, idle, false)).toBe(null)
    expect(refreshed.outcome).toBe('warm')
    expect(refreshed.track.halt).toBe(null)
    expect(stopOf(refreshed.track, ON, idle + MINUTE)).toBe('wait')
  })

  test('that fails takes nothing from the three tries of the schedule', () => {
    const failure: RefreshResult = {
      ...refresh(idle, 0),
      reply: 'api-error',
      tokens: { input: 0, output: 0, read: 0, write5m: 0, write1h: 0 },
    }
    const twice = afterRefresh(
      afterRefresh(secondTurn(ON), failure).track,
      failure,
    ).track
    const onDemand = afterDemandRefresh(twice, failure)
    const scheduled = afterRefresh(twice, failure)

    expect(scheduled.outcome).toBe('error')
    expect(scheduled.track.halt).toBe('error')
    expect(onDemand.outcome).toBe('retry')
    expect(onDemand.track.halt).toBe(null)
    expect(onDemand.track.failures).toBe(2)
    expect(onDemand.track.retryAt).toBe(twice.retryAt)
    expect(onDemand.track.pendingSince).toBe(null)
  })

  test('that works is settled like a scheduled one', () => {
    const track = secondTurn(ON)

    expect(afterDemandRefresh(track, refresh(idle, PREFIX))).toEqual(
      afterRefresh(track, refresh(idle, PREFIX)),
    )
  })

  test('is refused as cold once the cache expired, and in its last 30 seconds', () => {
    const track = secondTurn(OFF)

    expect(refusalNow(track, START + HOUR - 31 * 1000, false)).toBe(null)
    expect(refusalNow(track, START + HOUR - 30 * 1000, false)).toBe('cold')
    expect(refusalNow(track, START + 2 * HOUR, false)).toBe('cold')
  })

  test('is refused as gone after a refresh that found no cache', () => {
    const missed = afterRefresh(secondTurn(ON), refresh(idle, SHORTER))

    expect(missed.outcome).toBe('miss')
    expect(refusalNow(missed.track, idle + 2 * MINUTE, false)).toBe('gone')
  })

  test('is refused as unfinished before a turn has finished', () => {
    const track = afterMain(undefined, response(START, 0, PREFIX), ON).track

    expect(refusalNow(track, idle, false)).toBe('unfinished')
  })

  test('is refused as unfinished when an interrupted turn added more than 10%', () => {
    const grown = afterMain(
      secondTurn(ON),
      response(START + MINUTE, PREFIX, PREFIX / 5),
      ON,
    ).track

    expect(refusalNow(grown, idle, false)).toBe('unfinished')
  })

  test('is refused while the conversation has made one request only, and sent after the second', () => {
    const one = finishedTurn(ON)

    expect(one.requests).toBe(1)
    expect(refusalNow(one, idle, false)).toBe('single')
    expect(secondTurn(ON).requests).toBe(2)
    expect(refusalNow(secondTurn(ON), idle, false)).toBe(null)
  })

  test('is sent for a conversation tracked before requests were counted', () => {
    const { requests, ...uncounted } = finishedTurn(ON)
    const next = afterMain(uncounted, response(START, PREFIX, 0), ON).track

    expect(requests).toBe(1)
    expect(refusalNow(uncounted, idle, false)).toBe(null)
    expect(next.requests).toBeUndefined()
  })

  test('is refused as busy while a request or a refresh is running', () => {
    expect(refusalNow(secondTurn(ON), idle, true)).toBe('busy')
  })

  test('is refused as fresh in the first minute after the cache was warmed', () => {
    const track = secondTurn(ON)
    const refreshed = afterRefresh(track, refresh(idle, PREFIX)).track

    expect(refusalNow(track, START + 59 * 1000, false)).toBe('fresh')
    expect(refusalNow(track, START + MINUTE, false)).toBe(null)
    expect(refusalNow(refreshed, idle + 30 * 1000, false)).toBe('fresh')
  })

  test('is refused as nothing before the first reply, and while nothing is cached', () => {
    const uncached = afterMain(undefined, response(START, 0, 0), ON).track

    expect(refusalNow(null, idle, false)).toBe('nothing')
    expect(refusalNow(uncached, idle, false)).toBe('nothing')
  })
})
