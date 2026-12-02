import type {
  PromptCacheMissCause,
  SessionMessage,
  SessionPromptCache,
} from 'claude-code'
import type { Engine, MockClock } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

import { coldExtra, ratesFor } from '../hooks/money'
import { NO_GAP, NO_TOTALS, sessionStatsOf, totalsFrom } from '../hooks/stats'
import { clock } from '../hooks/view'
import type { GapRecord } from '../types'

import {
  HOUR,
  MINUTE,
  MODEL,
  PREFIX,
  SESSION,
  START,
  turnUsage,
  warmReply,
  world,
} from './world'

const TICK = 5000
const SAID: readonly SessionMessage[] = [
  { role: 'user', text: 'hello', toolUses: [] },
]
const OFFSET = -new Date(START).getTimezoneOffset()
const DAY = 24 * HOUR
const OLD_SESSION = {
  's:old': {
    version: 1,
    updatedAt: START - 100 * DAY,
    gaps: [
      {
        ...NO_GAP,
        startedAt: START - 101 * DAY,
        at: START - 100 * DAY,
        outcome: 'none',
        refreshes: 2,
        spentUsd: 0.5,
      },
    ],
  },
}
const LOST = {
  [`s:other`]: {
    version: 1,
    updatedAt: START - HOUR,
    gaps: [
      {
        ...NO_GAP,
        startedAt: START - 3 * HOUR,
        at: START - HOUR,
        outcome: 'none',
        refreshes: 4,
        spentUsd: 0.28,
      },
    ],
  },
}
let turns = 0

async function begin($: Engine): Promise<void> {
  await $.session.start({
    cwd: '/work',
    surface: 'terminal',
    isInteractive: true,
  })
}

async function request($: Engine, agentId?: string): Promise<void> {
  turns += 1
  const stream = $.turn.step({
    turnId: `turn-${String(turns)}`,
    index: 0,
    model: MODEL,
    messageCount: 3,
    ...(agentId === undefined ? {} : { agentId }),
  })
  let step = await stream.next()
  while (step.done !== true) {
    step = await stream.next()
  }
}

async function finish($: Engine): Promise<void> {
  await $.turn.complete({
    turnId: `turn-${String(turns)}`,
    answer: 'ok',
    durationMs: 1000,
    isAborted: false,
    reason: 'answer',
  })
}

async function ask($: Engine): Promise<void> {
  await request($)
  await finish($)
}

function hhmm(sinceStartMs: number): string {
  return clock(START + sinceStartMs, OFFSET)
}

async function wait(time: MockClock | null, ms: number): Promise<void> {
  if (time === null) {
    throw new Error('This world has a clock moved by hand')
  }
  await time.advance(ms)
  await time.settle()
}

function texts(statuses: readonly (string | undefined)[]): string[] {
  return statuses.filter(text => text !== undefined)
}

function gaps(stored: ReadonlyMap<string, unknown>): readonly GapRecord[] {
  return sessionStatsOf(stored.get(`s:${SESSION}`))?.gaps ?? []
}

function lastStatus(statuses: readonly (string | undefined)[]): string {
  return statuses.at(-1) ?? ''
}

function engineCache(
  requestAt: number,
  causes: readonly PromptCacheMissCause[],
): SessionPromptCache {
  return {
    isWarm: true,
    expiresAt: requestAt + HOUR,
    ttl: '1h',
    lastMissCauses: [...causes],
  }
}

const REWRITE = turnUsage({
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: PREFIX,
  ephemeral_1h_input_tokens: PREFIX,
})

describe('tracking the cache', () => {
  test('shows waiting, then warm with the expiry and the next refresh', async ($, on) => {
    const seen = world(on)
    await begin($)
    expect(lastStatus(seen.statuses)).toStartWith(
      '◌ waiting for the first reply',
    )

    await ask($)
    await wait(seen.clock, TICK)

    expect(lastStatus(seen.statuses)).toStartWith(
      `\u25cf warm 60m \u00b7 expires ${hhmm(HOUR)} \u00b7 next refresh ${hhmm(55 * MINUTE)}`,
    )
    expect(lastStatus(seen.statuses)).toEndWith('net +$0.00 (7d)')
  })

  test('ignores the requests of a subagent', async ($, on) => {
    const seen = world(on)
    await begin($)
    await request($, 'agent-1')
    await wait(seen.clock, TICK)

    expect(lastStatus(seen.statuses)).toStartWith(
      '◌ waiting for the first reply',
    )
  })

  test('draws nothing and refreshes nothing where no surface is attached', async ($, on) => {
    const seen = world(on, { surfaces: [] })
    await $.session.start({ cwd: '/work', surface: null, isInteractive: false })
    await ask($)
    await wait(seen.clock, 2 * HOUR)

    expect(seen.prompts).toEqual([])
    expect(texts(seen.statuses)).toEqual([])
  })
})

describe('refreshing', () => {
  test('sends one refresh 5 minutes before the cache expires, and counts its cost at once', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)

    await wait(seen.clock, 55 * MINUTE - TICK)
    expect(seen.prompts).toEqual([])
    await wait(seen.clock, 2 * TICK)

    expect(seen.prompts).toHaveLength(1)
    expect(seen.prompts[0]).toStartWith('[cashwarm] Automated cache refresh')
    const [gap] = gaps(seen.stored)
    expect(gap?.outcome).toBe('open')
    expect(gap?.refreshes).toBe(1)
    expect(gap?.spentUsd).toBeGreaterThan(0)
    expect(Math.round((gap?.ledgerUsd ?? 0) * 100)).toBe(2)
    expect(lastStatus(seen.statuses)).toStartWith('LOSING −$0.0')
  })

  test('keeps refreshing every 55 minutes and stops after 12 in a 12 hour window', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 13 * HOUR)

    expect(seen.prompts).toHaveLength(12)
    expect(lastStatus(seen.statuses)).toContain(`cold since ${hhmm(12 * HOUR)}`)
  })

  test('waits for a finished turn before the first refresh', async ($, on) => {
    const seen = world(on)
    await begin($)
    await request($)
    await wait(seen.clock, 58 * MINUTE)

    expect(seen.prompts).toEqual([])
    expect(lastStatus(seen.statuses)).toMatch(
      /refresh starts after a finished turn/,
    )
  })

  test('sends none while a request of the conversation is in flight', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 55 * MINUTE - TICK)
    turns += 1
    const stream = $.turn.step({
      turnId: `turn-${String(turns)}`,
      index: 0,
      model: MODEL,
      messageCount: 5,
    })
    await stream.next()
    await wait(seen.clock, 2 * TICK)

    expect(seen.prompts).toEqual([])
  })

  test('sends none from a timer that fires after the cache expired', async ($, on) => {
    const seen = world(on, { isClockByHand: true })
    await begin($)
    await ask($)
    seen.hand.now = START + 61 * MINUTE
    const changed = seen.nextStatus()
    seen.hand.periods.shift()?.()

    expect(await changed).toStartWith(`\u25cb cold since ${hhmm(HOUR)}`)
    expect(seen.prompts).toEqual([])
  })

  test(
    'sends none when refreshing is off, and still shows the expiry',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await ask($)
      await wait(seen.clock, 56 * MINUTE)

      expect(seen.prompts).toEqual([])
      expect(lastStatus(seen.statuses)).toStartWith(
        `\u25cf warm 4m \u00b7 expires ${hhmm(HOUR)} \u00b7 refresh off \u00b7 cold costs \u2248 $`,
      )
    },
  )

  test(
    'sends none when the window ends before the cache does',
    { options: { windowHours: 0.2 } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await ask($)
      await wait(seen.clock, 56 * MINUTE)

      expect(seen.prompts).toEqual([])
      expect(lastStatus(seen.statuses)).toMatch(
        /0\.2h reached, no more refreshes/,
      )
    },
  )

  test('pauses for a model with no list price', async ($, on) => {
    const seen = world(on)
    seen.state.usage = turnUsage({ model: 'claude-opus-9' })
    await begin($)
    await ask($)
    await wait(seen.clock, 56 * MINUTE)

    expect(seen.prompts).toEqual([])
    expect(lastStatus(seen.statuses)).toMatch(
      /no list price for claude-opus-9, refresh paused/,
    )
  })
})

describe('after the computer slept', () => {
  test('sends no refresh in a short wake just before the cache expires', async ($, on) => {
    const seen = world(on, { isClockByHand: true })
    await begin($)
    await ask($)
    const due = seen.nextStatus()
    await seen.hand.tick(START + 59 * MINUTE)
    expect(await due).toContain('refresh due')
    for (let second = 5; second < 60; second += 5) {
      await seen.hand.tick(START + 59 * MINUTE + second * 1000)
    }
    const cold = seen.nextStatus()
    await seen.hand.tick(START + HOUR)

    expect(await cold).toStartWith(`\u25cb cold since ${hhmm(HOUR)}`)
    expect(seen.prompts).toEqual([])
  })

  test('refreshes once the computer has been awake for a minute', async ($, on) => {
    const seen = world(on, { isClockByHand: true })
    await begin($)
    await ask($)
    const due = seen.nextStatus()
    await seen.hand.tick(START + 56 * MINUTE)
    expect(await due).toContain('refresh due')
    for (let second = 5; second < 60; second += 5) {
      await seen.hand.tick(START + 56 * MINUTE + second * 1000)
    }
    expect(seen.prompts).toEqual([])
    const refreshing = seen.nextStatus()
    await seen.hand.tick(START + 57 * MINUTE)

    expect(await refreshing).toStartWith('\u25cc refreshing')
    expect(seen.prompts).toHaveLength(1)
  })
})

describe('a refresh that goes wrong', () => {
  test('stops after a miss and files its cost under misses', async ($, on) => {
    const seen = world(on)
    seen.replies.push(warmReply(30_000))
    await begin($)
    await ask($)
    await wait(seen.clock, 3 * HOUR)

    expect(seen.prompts).toHaveLength(1)
    const [gap] = gaps(seen.stored)
    expect(gap?.misses).toBe(1)
    expect(gap?.missUsd).toBe(gap?.spentUsd)
  })

  test('counts a refresh that read the prefix but also wrote it again as a miss', async ($, on) => {
    const seen = world(on)
    seen.replies.push({
      isAnswered: true,
      text: 'ok',
      usage: {
        input_tokens: 49,
        output_tokens: 4,
        cache_read_input_tokens: PREFIX,
        cache_creation_input_tokens: PREFIX,
      },
    })
    await begin($)
    await ask($)
    await wait(seen.clock, 3 * HOUR)

    expect(seen.prompts).toHaveLength(1)
    expect(gaps(seen.stored)[0]?.misses).toBe(1)
  })

  test('retries an API error at most 3 times, then stops and says why', async ($, on) => {
    const seen = world(on)
    const failure = {
      isAnswered: false,
      reason: 'api-error',
      status: 529,
      error: 'overloaded',
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    } as const
    seen.replies.push(failure, failure, failure, failure)
    await begin($)
    await ask($)
    await wait(seen.clock, 59 * MINUTE)

    expect(seen.prompts).toHaveLength(3)
    expect(lastStatus(seen.statuses)).toMatch(/the refresh failed, stopped/)
    expect(gaps(seen.stored)).toEqual([])
  })

  test('says the refresh failed when the answer comes after the cache expired', async ($, on) => {
    const seen = world(on, { slowLedgerMs: 6 * MINUTE })
    seen.replies.push({
      isAnswered: false,
      reason: 'api-error',
      status: null,
      error: 'unknown',
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    })
    await begin($)
    await ask($)
    await wait(seen.clock, 2 * HOUR)

    expect(seen.prompts).toHaveLength(1)
    expect(lastStatus(seen.statuses)).toContain(
      `cold since ${hhmm(HOUR)} \u00b7 the refresh failed, stopped`,
    )
  })

  test('recovers when a retry succeeds', async ($, on) => {
    const seen = world(on)
    seen.replies.push({
      isAnswered: false,
      reason: 'aborted',
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    })
    await begin($)
    await ask($)
    await wait(seen.clock, 59 * MINUTE)

    expect(seen.prompts).toHaveLength(2)
    expect(lastStatus(seen.statuses)).toMatch(/\u25cf warm \d+m \u00b7 expires/)
    expect(lastStatus(seen.statuses)).not.toContain('stopped')
  })

  test('says so where there is nothing to fork', async ($, on) => {
    const seen = world(on)
    seen.replies.push({ isAnswered: false, reason: 'nothing-to-fork' })
    await begin($)
    await ask($)
    await wait(seen.clock, 59 * MINUTE)

    expect(seen.prompts).toHaveLength(1)
    expect(lastStatus(seen.statuses)).toMatch(/refresh not available here/)
  })
})

describe('what a return settles', () => {
  test('counts a saving only for a warm return after the TTL', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 2 * HOUR)
    seen.state.usage = turnUsage({ cache_read_input_tokens: PREFIX })
    await ask($)

    const [gap] = gaps(seen.stored)
    const rates = ratesFor(MODEL, PREFIX)
    expect(gap?.outcome).toBe('paid')
    expect(gap?.refreshes).toBe(2)
    expect(gap?.savedTokens).toBe(PREFIX)
    expect(gap?.savedUsd).toBe(
      rates === undefined ? -1 : coldExtra(rates, PREFIX, '1h'),
    )
    expect(lastStatus(seen.statuses)).toMatch(/net \+\$/)
  })

  test('counts no saving for a return the refresh was not needed for', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 57 * MINUTE)
    await ask($)

    const [gap] = gaps(seen.stored)
    expect(gap?.outcome).toBe('early')
    expect(gap?.savedUsd).toBe(0)
    expect(gap?.spentUsd).toBeGreaterThan(0)
  })

  test('counts no saving for a return that still re-wrote the prefix', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 2 * HOUR)
    seen.state.usage = turnUsage({
      cache_read_input_tokens: 30_000,
      cache_creation_input_tokens: 70_000,
      ephemeral_1h_input_tokens: 70_000,
    })
    await ask($)

    expect(gaps(seen.stored)[0]?.outcome).toBe('cold')
    expect(gaps(seen.stored)[0]?.savedUsd).toBe(0)
  })

  test('keeps the reason Claude Code gives when a refreshed conversation still comes back cold', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 2 * HOUR)
    seen.state.usage = REWRITE
    seen.state.promptCache = engineCache(START + 2 * HOUR, [
      'system_prompt_changed',
    ])
    await ask($)

    expect(gaps(seen.stored)[0]?.outcome).toBe('cold')
    expect(gaps(seen.stored)[0]?.causes).toEqual(['system_prompt_changed'])
  })

  test(
    'leaves out of missed while off a cold return that came from a change in the request',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await ask($)
      await wait(seen.clock, 2 * HOUR)
      seen.state.usage = REWRITE
      seen.state.promptCache = engineCache(START + 2 * HOUR, [
        'ttl_expired_1h',
        'tools_changed',
      ])
      await ask($)

      expect(gaps(seen.stored)).toEqual([])
    },
  )

  test(
    'counts as missed while off a cold return that came from the expiry alone',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await ask($)
      await wait(seen.clock, 2 * HOUR)
      seen.state.usage = REWRITE
      seen.state.promptCache = engineCache(START + 2 * HOUR, ['ttl_expired_1h'])
      await ask($)

      expect(gaps(seen.stored)[0]?.outcome).toBe('off')
    },
  )

  test(
    'trusts no reason left over from an earlier request',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await ask($)
      await wait(seen.clock, 2 * HOUR)
      seen.state.usage = REWRITE
      seen.state.promptCache = engineCache(START, ['tools_changed'])
      await ask($)

      expect(gaps(seen.stored)[0]?.outcome).toBe('off')
    },
  )

  test(
    'logs what a cold return cost while refreshing was off, apart from the real net',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await ask($)
      await wait(seen.clock, 2 * HOUR)
      seen.state.usage = turnUsage({
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: PREFIX,
        ephemeral_1h_input_tokens: PREFIX,
      })
      await ask($)

      const [gap] = gaps(seen.stored)
      expect(gap?.outcome).toBe('off')
      expect(gap?.spentUsd).toBe(0)
      expect(gap?.savedUsd).toBe(0)
      expect(gap?.offExtraUsd).toBeGreaterThan(0)
      expect(gap?.offNetUsd).toBeLessThan(gap?.offExtraUsd ?? 0)
      expect(gap?.offNetUsd).toBeGreaterThan(0)
      expect(lastStatus(seen.statuses)).toEndWith('net +$0.00 (7d)')
    },
  )
})

describe('what ends a gap', () => {
  test('files the refreshes of a session that ends as never returned to', async ($, on) => {
    const seen = world(on)
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    await begin($)
    await ask($)
    await wait(seen.clock, 56 * MINUTE)
    await $.session.end({
      reason: 'prompt_input_exit',
      sessionId: SESSION,
      resume: { id: SESSION },
    })

    expect(gaps(seen.stored)[0]?.outcome).toBe('none')
  })

  test('stops after a compaction, but not after one that was only prepared', async ($, on) => {
    const seen = world(on)
    on('session.compact', (_$, e) => ({ messages: e.messages }))
    await begin($)
    await ask($)
    await $.session.compact({ trigger: 'precompute', messages: SAID })
    await wait(seen.clock, 56 * MINUTE)
    expect(seen.prompts).toHaveLength(1)

    await $.session.compact({ trigger: 'manual', messages: SAID })
    await wait(seen.clock, 2 * HOUR)

    expect(seen.prompts).toHaveLength(1)
    expect(gaps(seen.stored)[0]?.outcome).toBe('none')
    expect(lastStatus(seen.statuses)).toMatch(/waiting for the first reply/)
  })

  test('still counts a refresh that was in flight when the conversation was reset', async ($, on) => {
    const seen = world(on, { slowForkMs: 30 * 1000 })
    on('session.compact', (_$, e) => ({ messages: e.messages }))
    await begin($)
    await ask($)
    await wait(seen.clock, 55 * MINUTE + TICK)
    expect(seen.prompts).toHaveLength(1)

    await $.session.compact({ trigger: 'manual', messages: SAID })
    expect(gaps(seen.stored)).toEqual([])
    await wait(seen.clock, MINUTE)

    const [gap] = gaps(seen.stored)
    expect(gap?.outcome).toBe('none')
    expect(gap?.refreshes).toBe(1)
    expect(gap?.spentUsd).toBeGreaterThan(0)
  })

  test('stops after a model switch', async ($, on) => {
    const seen = world(on)
    on('classic.PostModelSwitch', () => ({}))
    await begin($)
    await ask($)
    await $.classic.PostModelSwitch({
      from_model: MODEL,
      to_model: 'claude-sonnet-5-5',
      requested_model: 'sonnet',
      pricing: 'catalog',
      source: 'command',
      context_tokens: PREFIX,
      prompt_cache_warm: true,
      cache_ttl: '1h',
      estimated_cache_write_usd: 1,
    })
    await wait(seen.clock, 2 * HOUR)

    expect(seen.prompts).toEqual([])
  })
})

describe('sessions sharing the store', () => {
  test('adds an old session to the archive on top of what another session just wrote there', async ($, on) => {
    const seen = world(on, {
      store: OLD_SESSION,
      othersWrite: { archive: { ...NO_TOTALS, refreshes: 1, spentUsd: 0.25 } },
    })
    on('classic.SessionStart', () => ({}))
    await $.classic.SessionStart({ source: 'resume' })

    const archive = totalsFrom(seen.stored.get('archive'))
    expect(seen.stored.has('s:old')).toBe(false)
    expect(archive?.refreshes).toBe(3)
    expect(archive?.spentUsd).toBe(0.75)
  })

  test('puts an old session back when the archive cannot be written', async ($, on) => {
    const seen = world(on, { store: OLD_SESSION, deniedWrites: ['archive'] })
    on('classic.SessionStart', () => ({}))
    await $.classic.SessionStart({ source: 'resume' })

    expect(seen.stored.get('s:old')).toEqual(OLD_SESSION['s:old'])
    expect(seen.stored.has('archive')).toBe(false)
  })

  test('starts in full when its kept settings cannot be cleaned', async ($, on) => {
    const seen = world(on, {
      store: { ...LOST, overrides: { windowHours: { value: 4, over: 8 } } },
      deniedWrites: ['overrides'],
    })
    await begin($)
    await wait(seen.clock, TICK)

    expect(lastStatus(seen.statuses)).toStartWith('LOSING \u2212$0.28 (7d)')
  })

  test('leaves an old session alone that another session folded first', async ($, on) => {
    const seen = world(on, {
      store: OLD_SESSION,
      othersWrite: { 's:old': undefined },
    })
    on('classic.SessionStart', () => ({}))
    await $.classic.SessionStart({ source: 'resume' })

    expect(seen.stored.has('archive')).toBe(false)
  })
})

describe('after /clear, /resume and /branch', () => {
  test('reads the stats again and redraws the status', async ($, on) => {
    const seen = world(on, { store: LOST })
    on('classic.SessionStart', () => ({}))

    for (const source of ['clear', 'resume', 'fork'] as const) {
      seen.statuses.length = 0
      await $.classic.SessionStart({ source })
      expect(lastStatus(seen.statuses)).toBe(
        'LOSING \u2212$0.28 (7d) \u00b7 \u25cc waiting for the first reply',
      )
    }
    seen.statuses.length = 0
    await $.classic.SessionStart({ source: 'compact' })
    expect(seen.statuses).toEqual([])
  })

  test('starts a new log file', async ($, on) => {
    const seen = world(on)
    on('classic.SessionStart', () => ({}))
    await begin($)
    await ask($)
    await wait(seen.clock, 56 * MINUTE)
    expect(seen.files.size).toBe(1)

    await $.classic.SessionStart({ source: 'clear' })
    await wait(seen.clock, 55 * MINUTE)
    expect(seen.files.size).toBe(2)
  })
})

describe('idle compaction', () => {
  test('lets an idle compaction through, then sends no refresh', async ($, on) => {
    const seen = world(on)
    on('session.compact', (_$, e) => ({ messages: e.messages }))
    await begin($)
    await ask($)
    await wait(seen.clock, 54 * MINUTE)

    const answer = await $.session.compact({ trigger: 'auto', messages: SAID })
    expect(answer.messages).toEqual(SAID)

    await wait(seen.clock, 2 * MINUTE)
    expect(seen.prompts).toEqual([])
  })

  test(
    'holds the first refresh back while idle compaction is on',
    { options: { leadMinutes: 30 } },
    async ($, on) => {
      const seen = world(on, { settings: { idleCompaction: true } })
      await begin($)
      await ask($)
      await wait(seen.clock, 54 * MINUTE)
      expect(seen.prompts).toEqual([])

      await wait(seen.clock, MINUTE)
      expect(seen.prompts).toHaveLength(1)
    },
  )
})
