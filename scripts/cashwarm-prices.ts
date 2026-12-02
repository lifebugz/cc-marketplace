import { readFile, writeFile } from 'node:fs/promises'

const SOURCE_PAGE = 'https://platform.claude.com/docs/en/about-claude/pricing'
const OUTPUT_PATH = 'plugins/cashwarm/hooks/prices.ts'
const COLUMNS = [
  'Model',
  'Base input tokens',
  '5m cache writes',
  '1h cache writes',
  'Cache hits and refreshes',
  'Output tokens',
] as const
const OVER_TIER = /\(for prompts over ([\d,]+) tokens\)/
const VERSIONED_NAME = /^Claude ([A-Za-z]+) (\d+(?:\.\d+)?)/
const PRICE_CELL = /^\$(\d+(?:\.\d+)?) \/ MTok/

export interface PriceRow {
  readonly model: string
  readonly overPromptTokens?: number
  readonly input: number
  readonly write5m: number
  readonly write1h: number
  readonly read: number
  readonly output: number
}

function cellsOf(line: string): string[] {
  return line
    .split('|')
    .slice(1, -1)
    .map(cell => cell.trim())
}

function isHeader(line: string): boolean {
  const cells = cellsOf(line)
  return (
    cells.length === COLUMNS.length &&
    COLUMNS.every((column, index) => cells[index] === column)
  )
}

function priceOf(cell: string | undefined, line: string): number {
  const match = PRICE_CELL.exec(cell ?? '')
  const digits = match?.[1]
  if (digits === undefined) {
    throw new Error(`No price in "${cell ?? ''}" of the row: ${line}`)
  }
  return Number(digits)
}

function rowOf(line: string): PriceRow {
  const cells = cellsOf(line)
  const name = cells[0] ?? ''
  const versioned = VERSIONED_NAME.exec(name)
  const family = versioned?.[1]
  const version = versioned?.[2]
  if (family === undefined || version === undefined) {
    throw new Error(`No model family and version in the row: ${line}`)
  }
  const tier = OVER_TIER.exec(name)?.[1]
  return {
    model: `${family.toLowerCase()}-${version.replace('.', '-')}`,
    ...(tier === undefined
      ? {}
      : { overPromptTokens: Number(tier.replaceAll(',', '')) }),
    input: priceOf(cells[1], line),
    write5m: priceOf(cells[2], line),
    write1h: priceOf(cells[3], line),
    read: priceOf(cells[4], line),
    output: priceOf(cells[5], line),
  }
}

export function parsePriceTable(markdown: string): PriceRow[] {
  const lines = markdown.split('\n')
  const header = lines.findIndex(isHeader)
  if (header === -1) {
    throw new Error(`No table with the columns: ${COLUMNS.join(' | ')}`)
  }
  const afterDivider = lines.slice(header + 2)
  const end = afterDivider.findIndex(line => !line.startsWith('|'))
  const rows = (end === -1 ? afterDivider : afterDivider.slice(0, end)).map(
    rowOf,
  )
  if (rows.length === 0) {
    throw new Error('The price table has no rows')
  }
  return rows
}

function fieldsOf(row: PriceRow): string[] {
  return [
    '  {',
    `    model: '${row.model}',`,
    ...(row.overPromptTokens === undefined
      ? []
      : [`    overPromptTokens: ${String(row.overPromptTokens)},`]),
    `    input: ${String(row.input)},`,
    `    write5m: ${String(row.write5m)},`,
    `    write1h: ${String(row.write1h)},`,
    `    read: ${String(row.read)},`,
    `    output: ${String(row.output)},`,
    '  },',
  ]
}

export function renderModule(
  rows: readonly PriceRow[],
  asOf: string,
  source: string,
): string {
  return [
    `export const PRICES_AS_OF = '${asOf}'`,
    'export const PRICES_SOURCE =',
    `  '${source}'`,
    '',
    'export interface PriceRow {',
    '  readonly model: string',
    '  readonly overPromptTokens?: number',
    '  readonly input: number',
    '  readonly write5m: number',
    '  readonly write1h: number',
    '  readonly read: number',
    '  readonly output: number',
    '}',
    '',
    'export const USD_PER_MTOK: readonly PriceRow[] = [',
    ...rows.flatMap(fieldsOf),
    ']',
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
  const location = process.argv[2] ?? `${SOURCE_PAGE}.md`
  const rows = parsePriceTable(await textOf(location))
  const asOf = new Date().toISOString().slice(0, 10)
  await writeFile(OUTPUT_PATH, renderModule(rows, asOf, SOURCE_PAGE))
  process.stdout.write(
    `Wrote ${String(rows.length)} price rows to ${OUTPUT_PATH} (as of ${asOf}).\n`,
  )
}
