import { readFile, writeFile } from 'node:fs/promises'

import type { PriceRow, PriceTable } from '../plugins/cashwarm/hooks/page.js'
import { PRICE_PAGE, priceTableOn } from '../plugins/cashwarm/hooks/page.js'

const OUTPUT_PATH = 'plugins/cashwarm/hooks/prices.ts'

function fieldsOf(row: PriceRow): string[] {
  return [
    '    {',
    `      model: '${row.model}',`,
    ...(row.overPromptTokens === undefined
      ? []
      : [`      overPromptTokens: ${String(row.overPromptTokens)},`]),
    `      input: ${String(row.input)},`,
    `      write5m: ${String(row.write5m)},`,
    `      write1h: ${String(row.write1h)},`,
    `      read: ${String(row.read)},`,
    `      output: ${String(row.output)},`,
    '    },',
  ]
}

export function renderModule(table: PriceTable): string {
  return [
    "import type { PriceTable } from './page'",
    '',
    'export const SHIPPED_PRICES: PriceTable = {',
    `  asOf: '${table.asOf}',`,
    '  rows: [',
    ...table.rows.flatMap(fieldsOf),
    '  ],',
    '}',
    '',
  ].join('\n')
}

async function textOf(location: string): Promise<string> {
  if (!location.startsWith('https://')) {
    return readFile(location, 'utf8')
  }
  const response = await fetch(location)
  if (!response.ok) {
    throw new Error(`${location} answered HTTP ${String(response.status)}`)
  }
  return response.text()
}

if (import.meta.main) {
  const location = process.argv[2] ?? PRICE_PAGE
  const table = priceTableOn(await textOf(location), Date.now())
  await writeFile(OUTPUT_PATH, renderModule(table))
  process.stdout.write(
    `Wrote ${String(table.rows.length)} price rows to ${OUTPUT_PATH} (as of ${table.asOf}).\n`,
  )
}
