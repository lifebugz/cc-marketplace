import { expect, test } from 'claude-code/testing'

import { keptPricesOf, parsePriceTable, priceTableOn } from '../hooks/page'

const PAGE = [
  '# Pricing',
  '',
  '| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |',
  '| - | - | - | - | - | - |',
  '| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |',
  '| Claude Mythos 5.2 ([limited availability](https://example.com/14604842)) | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok<sup>1</sup> | $40 / MTok |',
  '| Claude Sonnet 4 ([retired](https://example.com/deprecations)) | $3 / MTok | $3.75 / MTok | $6 / MTok | $0.30 / MTok | $15 / MTok |',
  '| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |',
  '| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |',
  '',
  '| Model | Batch input | Batch output |',
  '| - | - | - |',
  '| Claude Opus 5.5 | $2 / MTok | $10 / MTok |',
].join('\n')

test('reads one row per model and tier from the first price table', () => {
  expect(parsePriceTable(PAGE)).toEqual([
    {
      model: 'opus-5-5',
      input: 4,
      write5m: 5,
      write1h: 8,
      read: 0.2,
      output: 20,
    },
    {
      model: 'mythos-5-2',
      input: 8,
      write5m: 10,
      write1h: 16,
      read: 0.2,
      output: 40,
    },
    {
      model: 'sonnet-4',
      input: 3,
      write5m: 3.75,
      write1h: 6,
      read: 0.3,
      output: 15,
    },
    {
      model: 'haiku-5-5',
      input: 0.1,
      write5m: 0.125,
      write1h: 0.2,
      read: 0.01,
      output: 0.5,
    },
    {
      model: 'haiku-5-5',
      overPromptTokens: 100_000,
      input: 0.5,
      write5m: 0.625,
      write1h: 1,
      read: 0.05,
      output: 2.5,
    },
  ])
})

test('refuses a page without the price table', () => {
  expect(() => parsePriceTable('# Pricing\n\nNo table here.')).toThrow(
    /no price table with the known columns/,
  )
})

test('refuses the page when a row has no usable price, without quoting it', () => {
  for (const cell of [
    'four dollars',
    '$0 / MTok',
    `$${'9'.repeat(400)} / MTok`,
  ]) {
    const broken = PAGE.split('$4 / MTok').join(cell)
    expect(() => parsePriceTable(broken)).toThrow(
      'row 1 of its price table is unreadable',
    )
  }
})

test('takes back a kept table, and drops one with a broken row', () => {
  const table = priceTableOn(PAGE, Date.UTC(2026, 0, 2))
  expect(keptPricesOf({ askedAt: 5, table })).toEqual({ askedAt: 5, table })
  const broken = { ...table, rows: [{ model: 'opus-5-5', input: '4' }] }
  expect(keptPricesOf({ askedAt: 5, table: broken })).toEqual({ askedAt: 5 })
  expect(keptPricesOf('nonsense')).toBeUndefined()
})
