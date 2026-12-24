import type {
  PromptCacheMissCause,
  SessionMessage,
  SessionPromptCache,
} from 'claude-code'
import type { Engine, MockClock } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

import { TITLE_ROWS, answerOf, callOf } from '../hooks/calls'
import { coldExtra, costOf, ratesFor } from '../hooks/money'
import { PRICE_PAGE, keptPricesOf, priceTableOn } from '../hooks/page'
import { NO_GAP, NO_TOTALS, sessionStatsOf, totalsFrom } from '../hooks/stats'
import { clock, usd } from '../hooks/view'
import type { GapRecord } from '../types'

import {
  HOUR,
  MINUTE,
  MODEL,
  PREFIX,
  SESSION,
  START,
  TRANSCRIPT,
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

async function talk($: Engine): Promise<void> {
  await ask($)
  await ask($)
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

const NEW_MODEL = 'claude-opus-9'
const PRICE_COLUMNS =
  '| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |'

function pageWith(name: string, read = '$0.20'): string {
  return [
    PRICE_COLUMNS,
    '| - | - | - | - | - | - |',
    `| Claude ${name} | $4 / MTok | $5 / MTok | $8 / MTok | ${read} / MTok | $20 / MTok |`,
  ].join('\n')
}

describe('a model the shipped price table does not list', () => {
  test('is priced from the price page, kept for every chat, and refreshed', async ($, on) => {
    const seen = world(on, { pricePage: pageWith('Opus 9') })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, 56 * MINUTE)

    expect(seen.fetched).toEqual([PRICE_PAGE])
    expect(seen.toasts).toEqual([])
    expect(seen.prompts).toHaveLength(1)
    expect(gaps(seen.stored)[0]?.spentUsd).toBeGreaterThan(0)
    expect(keptPricesOf(seen.stored.get('prices'))?.table?.rows).toHaveLength(1)
  })

  test('is priced from the kept table with no request', async ($, on) => {
    const seen = world(on, {
      store: {
        prices: {
          askedAt: START - HOUR,
          table: priceTableOn(pageWith('Opus 9'), START - HOUR),
        },
      },
    })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, 56 * MINUTE)

    expect(seen.fetched).toEqual([])
    expect(seen.prompts).toHaveLength(1)
  })

  test('stays paused when the page does not list it, and says so once', async ($, on) => {
    const seen = world(on, { pricePage: pageWith('Opus 8') })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, 50 * MINUTE)
    expect(seen.fetched).toHaveLength(1)
    await wait(seen.clock, 15 * MINUTE)

    expect(seen.fetched).toHaveLength(2)
    expect(seen.prompts).toEqual([])
    expect(seen.toasts).toEqual([
      "no price from Anthropic's price page: it does not list claude-opus-9 yet \u00b7 next try in 1h",
    ])
  })

  test('says why when the page cannot be read', async ($, on) => {
    const seen = world(on)
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, MINUTE)

    expect(seen.toasts[0]).toContain('it answered HTTP 503')
    expect(lastStatus(seen.statuses)).toContain('no list price')
  })

  test('waits when another chat asked the page within the hour', async ($, on) => {
    const seen = world(on, {
      pricePage: pageWith('Opus 9'),
      store: { prices: { askedAt: START - 30 * MINUTE } },
    })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, 20 * MINUTE)
    expect(seen.fetched).toEqual([])
    await wait(seen.clock, 12 * MINUTE)

    expect(seen.fetched).toHaveLength(1)
  })

  test('lets one chat ask when two start together, and uses what it found', async ($, on) => {
    const seen = world(on, {
      pricePage: pageWith('Opus 9'),
      othersWrite: {
        prices: {
          askedAt: START,
          table: priceTableOn(pageWith('Opus 9'), START),
        },
      },
    })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, 56 * MINUTE)

    expect(seen.fetched).toEqual([])
    expect(seen.prompts).toHaveLength(1)
  })

  test('keeps the table it had when the page cannot be read', async ($, on) => {
    const table = priceTableOn(pageWith('Opus 8'), START - DAY)
    const seen = world(on, {
      store: { prices: { askedAt: START - DAY, table } },
    })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, MINUTE)

    expect(seen.fetched).toHaveLength(1)
    expect(keptPricesOf(seen.stored.get('prices'))?.table).toEqual(table)
  })

  test('does not blame the page when the store refuses the write', async ($, on) => {
    const seen = world(on, {
      pricePage: pageWith('Opus 9'),
      deniedWrites: ['prices'],
    })
    seen.state.usage = turnUsage({ model: NEW_MODEL })
    await begin($)
    await talk($)
    await wait(seen.clock, 2 * MINUTE)

    expect(seen.fetched).toEqual([])
    expect(seen.toasts).toEqual([])
  })

  test('asks the page nothing about a model that is not Claude', async ($, on) => {
    const seen = world(on, { pricePage: pageWith('Opus 9') })
    seen.state.usage = turnUsage({ model: 'some-other-model' })
    await begin($)
    await talk($)
    await wait(seen.clock, 5 * MINUTE)

    expect(seen.fetched).toEqual([])
  })
})

describe('a model both the kept and the shipped table list', () => {
  for (const [age, keptAt, isKeptUsed] of [
    ['newer', Date.UTC(2100, 0, 1), true],
    ['older', Date.UTC(2020, 0, 1), false],
  ] as const) {
    test(`takes the newer price when the kept table is ${age}`, async ($, on) => {
      const seen = world(on, {
        store: {
          prices: {
            askedAt: START,
            table: priceTableOn(pageWith('Opus 5.6', '$2'), keptAt),
          },
        },
      })
      await begin($)
      await talk($)
      await wait(seen.clock, 56 * MINUTE)

      const spent = gaps(seen.stored)[0]?.spentUsd ?? 0
      expect(spent).toBeGreaterThan(0)
      expect(spent > 0.1).toBe(isKeptUsed)
    })
  }
})

test('asks the price page nothing about a model it has a price for', async ($, on) => {
  const seen = world(on)
  await begin($)
  await talk($)
  await wait(seen.clock, 56 * MINUTE)

  expect(seen.fetched).toEqual([])
  expect(seen.prompts).toHaveLength(1)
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

const NOW = {
  command: 'cashwarm',
  args: 'now',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 120 },
} as const
const ALL = { ...NOW, args: 'all' } as const
const HEADLESS = { ...NOW, command: 'cashwarm-all', args: '' } as const
const WARM_FORK = {
  input: 49,
  output: 4,
  read: PREFIX,
  write5m: 100,
  write1h: 0,
}
const COLD_WORDS =
  'not refreshed: the cache is cold, a refresh would re-write the whole conversation'

function warmForkCost(): string {
  const rates = ratesFor(MODEL, PREFIX)
  return rates === undefined ? 'no price' : usd(costOf(rates, WARM_FORK))
}

function refreshRows(files: ReadonlyMap<string, string>): string[] {
  return [...files.values()]
    .flatMap(text => text.split('\n'))
    .filter(line => line.includes('"event":"refresh"'))
}

function answerKeys(stored: ReadonlyMap<string, unknown>): string[] {
  return [...stored.keys()].filter(key => key.startsWith('answer:'))
}

describe('/cashwarm now', () => {
  test(
    'refreshes this chat though refreshing is off, counts the cost and gives the new expiry',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await talk($)
      await wait(seen.clock, 10 * MINUTE)

      expect(await $.command.run(NOW)).toEqual({})
      await wait(seen.clock, 0)

      expect(seen.prompts).toHaveLength(1)
      const [gap] = gaps(seen.stored)
      expect(gap?.refreshes).toBe(1)
      expect(gap?.spentUsd).toBeGreaterThan(0)
      expect(seen.barToasts.at(-1)).toEqual({
        text: `refreshed \u2248 ${warmForkCost()} \u00b7 warm until ${hhmm(70 * MINUTE)}`,
        key: 'cashwarm',
      })
      expect(refreshRows(seen.files)).toHaveLength(1)
      expect(refreshRows(seen.files)[0]).toContain('"by":"you"')
      expect(lastStatus(seen.statuses)).toContain(
        `\u25cf warm 60m \u00b7 expires ${hhmm(70 * MINUTE)} \u00b7 refresh off`,
      )
      expect(seen.opened).toEqual([])
    },
  )

  test(
    'refreshes after the window ended',
    { options: { windowHours: 0.2 } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await talk($)
      await wait(seen.clock, 30 * MINUTE)
      await $.command.run(NOW)
      await wait(seen.clock, 0)

      expect(seen.prompts).toHaveLength(1)
      expect(lastStatus(seen.statuses)).toContain(
        `expires ${hhmm(90 * MINUTE)} \u00b7 0.2h reached, no more refreshes`,
      )
    },
  )

  test(
    'sends nothing for a cold cache and says why',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await talk($)
      await wait(seen.clock, 61 * MINUTE)
      await $.command.run(NOW)
      await wait(seen.clock, 0)

      expect(seen.prompts).toEqual([])
      expect(seen.barToasts.at(-1)?.text).toBe(COLD_WORDS)
      expect(gaps(seen.stored)).toEqual([])
      expect(refreshRows(seen.files)).toEqual([])
    },
  )

  test('sends nothing while the chat has made one request only, and says why', async ($, on) => {
    const seen = world(on)
    await begin($)
    await ask($)
    await wait(seen.clock, 10 * MINUTE)
    await $.command.run(NOW)
    await wait(seen.clock, 0)

    expect(seen.prompts).toEqual([])
    expect(seen.barToasts.at(-1)?.text).toBe(
      'not refreshed: one request on this cache so far, a refresh would re-write about half of it',
    )
    expect(gaps(seen.stored)).toEqual([])
  })

  test('leaves the automatic refreshes alone when it fails three times', async ($, on) => {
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
    seen.replies.push(failure, failure, failure)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    for (let tries = 0; tries < 3; tries += 1) {
      await $.command.run(NOW)
      await wait(seen.clock, 0)
      expect(seen.barToasts.at(-1)?.text).toBe('the refresh failed')
    }
    expect(seen.prompts).toHaveLength(3)
    expect(lastStatus(seen.statuses)).not.toContain('stopped')

    await wait(seen.clock, 46 * MINUTE)
    expect(seen.prompts).toHaveLength(4)
    expect(lastStatus(seen.statuses)).toMatch(/\u25cf warm \d+m \u00b7 expires/)
  })

  test('says what a refresh cost that found the cache gone', async ($, on) => {
    const seen = world(on)
    seen.replies.push(warmReply(30_000))
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    await $.command.run(NOW)
    await wait(seen.clock, 0)

    expect(seen.barToasts.at(-1)?.text).toMatch(
      /^the refresh found the cache gone and re-wrote the conversation \u2248 \$0\.\d+$/,
    )
    expect(gaps(seen.stored)[0]?.misses).toBe(1)
  })

  test('says what a refresh cost that a new request overtook', async ($, on) => {
    const seen = world(on, { slowForkMs: 30 * 1000 })
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    await $.command.run(NOW)
    await wait(seen.clock, 1000)
    await ask($)
    await wait(seen.clock, 30 * 1000)

    expect(seen.prompts).toHaveLength(1)
    expect(seen.barToasts.at(-1)?.text).toBe(
      `refreshed \u2248 ${warmForkCost()} \u00b7 warm until ${hhmm(70 * MINUTE + 1000)}`,
    )
  })

  test('says what a refresh cost when the conversation was reset meanwhile', async ($, on) => {
    const seen = world(on, { slowForkMs: 30 * 1000 })
    on('session.compact', (_$, e) => ({ messages: e.messages }))
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    await $.command.run(NOW)
    await wait(seen.clock, 1000)
    await $.session.compact({ trigger: 'manual', messages: SAID })
    await wait(seen.clock, 30 * 1000)

    expect(seen.barToasts.at(-1)?.text).toBe(
      `the conversation was reset during the refresh \u2248 ${warmForkCost()}`,
    )
    expect(gaps(seen.stored)[0]?.refreshes).toBe(1)
  })

  test('pays once when asked twice in a row', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    await $.command.run(NOW)
    await wait(seen.clock, 10 * 1000)
    await $.command.run(NOW)
    await wait(seen.clock, 0)

    expect(seen.prompts).toHaveLength(1)
    expect(seen.barToasts.at(-1)?.text).toBe(
      'not refreshed: the cache was warmed less than a minute ago',
    )
  })

  test('sends nothing while a request of the conversation is in flight', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    turns += 1
    const stream = $.turn.step({
      turnId: `turn-${String(turns)}`,
      index: 0,
      model: MODEL,
      messageCount: 5,
    })
    await stream.next()
    await $.command.run(NOW)
    await wait(seen.clock, 0)

    expect(seen.prompts).toEqual([])
    expect(seen.barToasts.at(-1)?.text).toBe(
      'not refreshed: a request is in flight, and it refreshes the cache itself',
    )
  })

  test('says how it is used for any other word, and leaves the pane alone', async ($, on) => {
    const seen = world(on)
    await begin($)

    expect(await $.command.run({ ...NOW, args: 'later' })).toEqual({})
    expect(seen.barToasts.at(-1)?.text).toBe(
      'usage: /cashwarm \u00b7 /cashwarm now \u00b7 /cashwarm all',
    )
    expect(seen.opened).toEqual([])
  })
})

describe('a call to refresh every open chat', () => {
  test('is answered once, with the cost of the refresh', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    seen.stored.set('call', { id: 'elsewhere:1', at: START + 10 * MINUTE })
    await wait(seen.clock, 4 * TICK)

    expect(seen.prompts).toHaveLength(1)
    const answer = answerOf(seen.stored.get(`answer:elsewhere:1/${SESSION}`))
    expect(answer?.id).toBe('elsewhere:1')
    expect(answer?.state).toBe('refreshed')
    expect(answer?.usd).toBe(gaps(seen.stored)[0]?.spentUsd)
    expect(refreshRows(seen.files)[0]).toContain('"by":"all"')
  })

  test(
    'is answered with the reason where the cache is cold',
    { options: { enabled: false } },
    async ($, on) => {
      const seen = world(on)
      await begin($)
      await talk($)
      await wait(seen.clock, 61 * MINUTE)
      seen.stored.set('call', { id: 'elsewhere:1', at: START + 61 * MINUTE })
      await wait(seen.clock, TICK)

      expect(seen.prompts).toEqual([])
      const answer = answerOf(seen.stored.get(`answer:elsewhere:1/${SESSION}`))
      expect(answer?.state).toBe('cold')
      expect(answer?.usd).toBe(0)
    },
  )

  test('sends no refresh when its answer cannot be written', async ($, on) => {
    const seen = world(on, {
      deniedWrites: [`answer:elsewhere:1/${SESSION}`],
    })
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    seen.stored.set('call', { id: 'elsewhere:1', at: START + 10 * MINUTE })
    await wait(seen.clock, 4 * TICK)

    expect(seen.prompts).toEqual([])
    expect(answerKeys(seen.stored)).toEqual([])
    expect(lastStatus(seen.statuses)).toMatch(/\u25cf warm 50m/)
  })

  test('is ignored once it is 30 seconds old', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    seen.stored.set('call', {
      id: 'elsewhere:1',
      at: START + 10 * MINUTE - 30 * 1000,
    })
    await wait(seen.clock, 4 * TICK)

    expect(seen.prompts).toEqual([])
    expect(answerKeys(seen.stored)).toEqual([])
  })

  test('is ignored where the stored value is not a call', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    seen.stored.set('call', 'now')
    await wait(seen.clock, 4 * TICK)

    expect(seen.prompts).toEqual([])
    expect(answerKeys(seen.stored)).toEqual([])
  })
})

describe('saying that this chat is open', () => {
  test('writes it on the first tick, then once a minute', async ($, on) => {
    const seen = world(on)
    await begin($)
    expect(seen.stored.has(`open:${SESSION}`)).toBe(false)

    await wait(seen.clock, TICK)
    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK,
      title: '',
      dir: '/work/shop',
    })
    await wait(seen.clock, 55 * 1000)
    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK,
      title: '',
      dir: '/work/shop',
    })
    await wait(seen.clock, TICK)
    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK + MINUTE,
      title: '',
      dir: '/work/shop',
    })
  })

  test('takes it back when the session ends', async ($, on) => {
    const seen = world(on)
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    await begin($)
    await wait(seen.clock, TICK)
    await $.session.end({
      reason: 'prompt_input_exit',
      sessionId: SESSION,
      resume: { id: SESSION },
    })
    expect(seen.stored.has(`open:${SESSION}`)).toBe(false)

    await wait(seen.clock, 2 * MINUTE)
    expect(seen.stored.has(`open:${SESSION}`)).toBe(false)
  })

  test('says it again in the session that follows /clear', async ($, on) => {
    const seen = world(on)
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    on('classic.SessionStart', () => ({}))
    await begin($)
    await wait(seen.clock, TICK)
    await $.session.end({
      reason: 'clear',
      sessionId: SESSION,
      resume: { id: SESSION },
    })
    await $.classic.SessionStart({ source: 'clear' })
    await wait(seen.clock, TICK)

    expect(seen.stored.has(`open:${SESSION}`)).toBe(true)
  })

  test('writes nothing where no surface is attached', async ($, on) => {
    const seen = world(on, { surfaces: [] })
    await $.session.start({ cwd: '/work', surface: null, isInteractive: false })
    await wait(seen.clock, 2 * MINUTE)

    expect([...seen.stored.keys()]).toEqual([])
  })
})

describe('the title and the folder a chat gives', () => {
  test('are the folder alone until the conversation file holds a title', async ($, on) => {
    const seen = world(on)
    await begin($)
    await wait(seen.clock, TICK)

    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK,
      title: '',
      dir: '/work/shop',
    })
    expect(seen.commands).toEqual([['grep', '-E', TITLE_ROWS, TRANSCRIPT]])
  })

  test('take the title Claude Code generated, after the turn that brought it', async ($, on) => {
    const seen = world(on)
    await begin($)
    await wait(seen.clock, TICK)
    seen.titleRows.push(
      '{"type":"ai-title","aiTitle":"Fix the login bug","sessionId":"s"}',
    )
    await talk($)
    await wait(seen.clock, MINUTE)

    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK + MINUTE,
      title: 'Fix the login bug',
      dir: '/work/shop',
    })
  })

  test('follow /rename on the next tick and leave the command as it was', async ($, on) => {
    const seen = world(on)
    on('command.run', { command: 'rename' }, () => ({ text: 'renamed' }))
    await begin($)
    await wait(seen.clock, TICK)
    seen.titleRows.push(
      '{"type":"ai-title","aiTitle":"Fix the login bug","sessionId":"s"}',
      '{"type":"custom-title","customTitle":"taxes 2026","sessionId":"s"}',
    )

    expect(
      await $.command.run({ ...NOW, command: 'rename', args: 'taxes 2026' }),
    ).toEqual({ text: 'renamed' })
    await wait(seen.clock, TICK)
    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + 2 * TICK,
      title: 'taxes 2026',
      dir: '/work/shop',
    })
  })

  test('read the conversation file once, and not again while nothing happens', async ($, on) => {
    const seen = world(on)
    await begin($)
    await wait(seen.clock, 5 * MINUTE)

    expect(seen.commands).toHaveLength(1)
  })

  test('show the folder from the home folder', async ($, on) => {
    const seen = world(on, {
      root: '/Users/sam/work/shop',
      env: { HOME: '/Users/sam' },
    })
    await begin($)
    await wait(seen.clock, TICK)

    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK,
      title: '',
      dir: '~/work/shop',
    })
  })

  test('are the folder alone where the conversation file cannot be searched', async ($, on) => {
    const seen = world(on, { hasNoGrep: true })
    seen.titleRows.push(
      '{"type":"custom-title","customTitle":"taxes 2026","sessionId":"s"}',
    )
    await begin($)
    await wait(seen.clock, TICK)

    expect(seen.stored.get(`open:${SESSION}`)).toEqual({
      at: START + TICK,
      title: '',
      dir: '/work/shop',
    })
  })

  test('search nothing where the session keeps no conversation file', async ($, on) => {
    const seen = world(on, { hasNoTranscript: true })
    await begin($)
    await wait(seen.clock, TICK)

    expect(seen.commands).toEqual([])
    expect(seen.stored.has(`open:${SESSION}`)).toBe(true)
  })

  test('go into the answer to a call', async ($, on) => {
    const seen = world(on)
    seen.titleRows.push(
      '{"type":"custom-title","customTitle":"taxes 2026","sessionId":"s"}',
    )
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    seen.stored.set('call', { id: 'elsewhere:1', at: START + 10 * MINUTE })
    await wait(seen.clock, 2 * TICK)

    const answer = answerOf(seen.stored.get(`answer:elsewhere:1/${SESSION}`))
    expect(answer?.title).toBe('taxes 2026')
    expect(answer?.dir).toBe('/work/shop')
  })
})

describe('/cashwarm all', () => {
  test('asks every open chat, sums up the answers of its own call and clears them', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)

    expect(await $.command.run(ALL)).toEqual({})
    const call = callOf(seen.stored.get('call'))
    expect(call?.at).toBe(START + 10 * MINUTE)
    seen.stored.set('answer:elsewhere', {
      id: call?.id,
      at: START + 10 * MINUTE,
      state: 'cold',
      usd: 0,
      title: 'api',
      dir: '/work/web',
    })
    seen.stored.set('answer:long-ago', {
      id: 'an-old-call',
      at: START,
      state: 'busy',
      usd: 0,
    })
    seen.stored.set('answer:another-asker', {
      id: 'a-call-of-now',
      at: START + 10 * MINUTE,
      state: 'busy',
      usd: 0,
    })
    await wait(seen.clock, 12 * 1000)

    expect(seen.prompts).toHaveLength(1)
    expect(seen.barToasts.map(toast => toast.text)).toEqual([
      'asked every open chat to refresh \u00b7 summary in 12s',
      `refreshed 1 chat \u2248 ${warmForkCost()} (shop) \u00b7 1 cold (api [web])`,
    ])
    expect(answerKeys(seen.stored)).toEqual(['answer:another-asker'])
  })

  test('keeps the answers of two calls that overlap apart', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    await $.command.run(ALL)
    await wait(seen.clock, 6 * 1000)
    await $.command.run(ALL)
    await wait(seen.clock, 12 * 1000)

    expect(seen.prompts).toHaveLength(1)
    expect(seen.barToasts.map(toast => toast.text)).toEqual([
      'asked every open chat to refresh \u00b7 summary in 12s',
      'asked every open chat to refresh \u00b7 summary in 12s',
      `refreshed 1 chat \u2248 ${warmForkCost()} (shop)`,
      'refreshed 0 chats \u00b7 1 already fresh (shop)',
    ])
    expect(answerKeys(seen.stored)).toEqual([])
  })

  test('counts an open chat that gave no answer, and forgets one that stopped saying it is open', async ($, on) => {
    const seen = world(on)
    await begin($)
    await talk($)
    await wait(seen.clock, 10 * MINUTE)
    seen.stored.set('open:silent', {
      at: START + 9 * MINUTE,
      title: 'taxes',
      dir: '/work/home',
    })
    seen.stored.set('open:long-closed', { at: START + 6 * MINUTE })
    await $.command.run(ALL)
    await wait(seen.clock, 12 * 1000)

    expect(seen.barToasts.at(-1)?.text).toBe(
      `refreshed 1 chat \u2248 ${warmForkCost()} (shop) \u00b7 1 did not answer (taxes [home])`,
    )
    expect(seen.stored.has('open:silent')).toBe(true)
    expect(seen.stored.has('open:long-closed')).toBe(false)
  })

  test('under claude -p counts the open chats that gave no answer', async ($, on) => {
    const seen = world(on, {
      surfaces: [],
      store: {
        'open:one': { at: START, title: 'api', dir: '/work/web' },
        'open:two': { at: START, title: 'taxes', dir: '/work/home' },
      },
    })
    await $.session.start({ cwd: '/work', surface: null, isInteractive: false })
    let text: string | undefined
    const answered = $.command.run(HEADLESS).then(answer => {
      text = answer.text ?? 'no text'
    })
    await wait(seen.clock, 0)
    const call = callOf(seen.stored.get('call'))
    seen.stored.set(`answer:${call?.id ?? ''}/one`, {
      id: call?.id,
      at: START + 1000,
      state: 'cold',
      usd: 0,
      title: 'api',
      dir: '/work/web',
    })
    await wait(seen.clock, 9 * 1000)
    await answered

    expect(text).toBe(
      [
        'refreshed 0 chats \u00b7 1 cold \u00b7 1 did not answer',
        '  cold            api    /work/web',
        '  did not answer  taxes  /work/home',
      ].join('\n'),
    )
    expect(seen.stored.has(`open:${SESSION}`)).toBe(false)
  })

  test('under claude -p asks, waits 9 seconds and answers with the summary as text', async ($, on) => {
    const seen = world(on, { surfaces: [] })
    await $.session.start({ cwd: '/work', surface: null, isInteractive: false })
    let text: string | undefined
    const answered = $.command.run(HEADLESS).then(answer => {
      text = answer.text ?? 'no text'
    })
    await wait(seen.clock, 0)
    const call = callOf(seen.stored.get('call'))
    seen.stored.set('answer:one', {
      id: call?.id,
      at: START + 1000,
      state: 'refreshed',
      usd: 0.07,
      title: 'api',
      dir: '/work/web',
    })
    seen.stored.set('answer:two', {
      id: call?.id,
      at: START + 1000,
      state: 'working',
      usd: 0,
      title: 'taxes',
      dir: '/work/home',
    })
    await wait(seen.clock, 8 * 1000)
    expect(text).toBeUndefined()

    await wait(seen.clock, 1000)
    await answered
    expect(text).toBe(
      [
        'refreshed 1 chat \u2248 $0.07 \u00b7 1 still refreshing',
        '  refreshed \u2248 $0.07  api    /work/web',
        '  still refreshing   taxes  /work/home',
      ].join('\n'),
    )
    expect(seen.prompts).toEqual([])
    expect(seen.toasts).toEqual([])
    expect(answerKeys(seen.stored)).toEqual([])
  })

  test('typed as /cashwarm-all in a terminal, answers with toasts and no text', async ($, on) => {
    const seen = world(on)
    await begin($)

    expect(await $.command.run(HEADLESS)).toEqual({})
    await wait(seen.clock, 12 * 1000)
    expect(seen.barToasts.map(toast => toast.text)).toEqual([
      'asked every open chat to refresh \u00b7 summary in 12s',
      'refreshed 0 chats \u00b7 1 nothing cached (shop)',
    ])
  })
})
