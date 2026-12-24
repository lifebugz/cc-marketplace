import { describe, expect, test } from 'claude-code/testing'

import {
  coldExtra,
  costOf,
  promptTokensOf,
  ratesFor,
  refreshCap,
  refreshCost,
} from '../hooks/money'
import type { Rates } from '../hooks/money'
import type { PriceRow } from '../hooks/page'
import { SHIPPED_PRICES } from '../hooks/prices'

const OVERHEAD = { input: 50, output: 200 }
const MTOK = 1_000_000

function listed(model: string, isOverTier = false): PriceRow {
  const row = SHIPPED_PRICES.rows.find(
    candidate =>
      candidate.model === model &&
      (candidate.overPromptTokens !== undefined) === isOverTier,
  )
  if (row === undefined) {
    throw new Error(`The price table has no ${model} row`)
  }
  return row
}

function known(model: string, promptTokens: number): Rates {
  const rates = ratesFor(model, promptTokens)
  if (rates === undefined) {
    throw new Error(`No rates for ${model}`)
  }
  return rates
}

function micros(usd: number): number {
  return Math.round(usd * MTOK)
}

describe('the price a model id gets', () => {
  test('takes the row of its own version, not a shorter one', () => {
    expect(known('claude-opus-5-5', 1000).input * MTOK).toBe(
      listed('opus-5-5').input,
    )
    expect(known('claude-opus-5-6', 1000).input * MTOK).toBe(
      listed('opus-5-6').input,
    )
    expect(known('claude-sonnet-5-6', 1000).input * MTOK).toBe(
      listed('sonnet-5-6').input,
    )
    expect(known('claude-opus-5', 1000).read * MTOK).toBe(listed('opus-5').read)
    expect(known('claude-sonnet-4-6', 1000).input * MTOK).toBe(
      listed('sonnet-4-6').input,
    )
    expect(known('claude-fable-5-2', 1000).output * MTOK).toBe(
      listed('fable-5-2').output,
    )
  })

  test('reads a dated id and a context suffix as the same model', () => {
    expect(known('claude-sonnet-4-20250514', 1000).input * MTOK).toBe(
      listed('sonnet-4').input,
    )
    expect(known('claude-haiku-4-5-20251001', 1000).read * MTOK).toBe(
      listed('haiku-4-5').read,
    )
    expect(known('claude-opus-5-5[1m]', 1000).write1h * MTOK).toBe(
      listed('opus-5-5').write1h,
    )
  })

  test('moves Haiku 5.5 to its higher tier past 100,000 prompt tokens', () => {
    const base = listed('haiku-5-5')
    const over = listed('haiku-5-5', true)
    expect(known('claude-haiku-5-5', 100_000).input * MTOK).toBe(base.input)
    expect(known('claude-haiku-5-5', 100_001).input * MTOK).toBe(over.input)
    expect(known('claude-haiku-5-5', 100_001).read * MTOK).toBe(over.read)
  })

  test('gives no price to a model the table does not list', () => {
    expect(ratesFor('claude-opus-9', 1000)).toBeUndefined()
    expect(ratesFor('claude-opus-5-12', 1000)).toBeUndefined()
    expect(ratesFor('some-other-model', 1000)).toBeUndefined()
  })
})

describe('what a refresh and a cold return cost', () => {
  test('prices a refresh as a read of the prefix plus its own tokens', () => {
    const row = listed('opus-5-5')
    const prefix = 327_000
    const expected =
      (prefix * row.read +
        OVERHEAD.input * row.input +
        OVERHEAD.output * row.output) /
      MTOK
    expect(
      micros(refreshCost(known('claude-opus-5-5', prefix), prefix, OVERHEAD)),
    ).toBe(micros(expected))
  })

  test('prices a cold return as the write price minus the read price', () => {
    const row = listed('opus-5-5')
    const rates = known('claude-opus-5-5', 327_000)
    expect(micros(coldExtra(rates, 327_000, '1h'))).toBe(
      micros((327_000 * (row.write1h - row.read)) / MTOK),
    )
    expect(micros(coldExtra(rates, 327_000, '5m'))).toBe(
      micros((327_000 * (row.write5m - row.read)) / MTOK),
    )
  })

  test('allows more refreshes than a 12 hour window needs on a long conversation', () => {
    const rates = known('claude-opus-5-5', 327_000)
    const cap = refreshCap(
      coldExtra(rates, 327_000, '1h'),
      refreshCost(rates, 327_000, OVERHEAD),
    )
    expect(cap).toBeGreaterThan(12)
  })

  test('caps a small conversation at a few refreshes', () => {
    const rates = known('claude-opus-5-5', 2000)
    const extra = coldExtra(rates, 2000, '1h')
    const cost = refreshCost(rates, 2000, OVERHEAD)
    const cap = refreshCap(extra, cost)
    expect(cap).toBeLessThan(12)
    expect(cap * cost).toBeLessThanOrEqual(extra)
    expect((cap + 1) * cost).toBeGreaterThan(extra)
  })

  test('prices every token kind of a usage record', () => {
    const row = listed('sonnet-5-5')
    const tokens = {
      input: 49,
      output: 4,
      read: 76_401,
      write5m: 148,
      write1h: 7,
    }
    expect(promptTokensOf(tokens)).toBe(49 + 76_401 + 148 + 7)
    expect(micros(costOf(known('claude-sonnet-5-5', 76_605), tokens))).toBe(
      micros(
        (49 * row.input +
          4 * row.output +
          76_401 * row.read +
          148 * row.write5m +
          7 * row.write1h) /
          MTOK,
      ),
    )
  })
})
