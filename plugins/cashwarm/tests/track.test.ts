import { describe, expect, test } from 'claude-code/testing'

import { coldExtra, ratesFor } from '../hooks/money'
import type { Settings } from '../hooks/plan'
import type { MainResponse, RefreshResult } from '../hooks/track'
import { afterMain, afterRefresh, afterRewind, afterTurn } from '../hooks/track'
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
