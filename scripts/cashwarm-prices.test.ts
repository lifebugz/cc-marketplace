import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parsePriceTable, renderModule } from './cashwarm-prices.js'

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

void test('reads one row per model and tier from the first price table', () => {
  assert.deepEqual(parsePriceTable(PAGE), [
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

void test('refuses a page without the price table', () => {
  assert.throws(
    () => parsePriceTable('# Pricing\n\nNo table here.'),
    /No table/,
  )
})

void test('refuses a row whose price it cannot read', () => {
  const broken = PAGE.replace('$4 / MTok', 'four dollars')
  assert.throws(() => parsePriceTable(broken), /No price in "four dollars"/)
})

void test('writes the date, the source and every row into the module', () => {
  const source = 'https://example.com/pricing'
  const text = renderModule(parsePriceTable(PAGE), '2026-01-02', source)

  assert.match(text, /^export const PRICES_AS_OF = '2026-01-02'$/m)
  assert.ok(text.includes(`'${source}'`))
  assert.equal(text.match(/model: '/g)?.length, 5)
  assert.match(text, /overPromptTokens: 100000,/)
})
