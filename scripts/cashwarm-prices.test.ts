import assert from 'node:assert/strict'
import { test } from 'node:test'

import { renderModule } from './cashwarm-prices.js'

void test('writes the date and every row into the module', () => {
  const row = { input: 1, write5m: 2, write1h: 3, read: 4, output: 5 }
  const text = renderModule({
    asOf: '2026-01-02',
    rows: [
      { model: 'opus-5-5', ...row },
      { model: 'haiku-5-5', overPromptTokens: 100_000, ...row },
    ],
  })

  assert.match(text, /^ {2}asOf: '2026-01-02',$/m)
  assert.equal(text.match(/model: '/g)?.length, 2)
  assert.match(text, /overPromptTokens: 100000,/)
})
