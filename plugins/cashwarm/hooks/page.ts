export const PRICE_PAGE =
  'https://platform.claude.com/docs/en/about-claude/pricing.md'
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
const PRICE_FIELDS = ['input', 'write5m', 'write1h', 'read', 'output'] as const

export interface PriceRow {
  readonly model: string
  readonly overPromptTokens?: number
  readonly input: number
  readonly write5m: number
  readonly write1h: number
  readonly read: number
  readonly output: number
}

export interface PriceTable {
  readonly asOf: string
  readonly rows: readonly PriceRow[]
}

export interface KeptPrices {
  readonly askedAt: number
  readonly table?: PriceTable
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

function isPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function priceOf(cell: string): number | undefined {
  const price = Number(PRICE_CELL.exec(cell)?.[1])
  return isPrice(price) ? price : undefined
}

function rowOf(line: string, index: number): PriceRow {
  const [name = '', ...cells] = cellsOf(line)
  const versioned = VERSIONED_NAME.exec(name)
  const family = versioned?.[1]
  const version = versioned?.[2]
  const [input, write5m, write1h, read, output] = cells.map(priceOf)
  if (
    family === undefined ||
    version === undefined ||
    input === undefined ||
    write5m === undefined ||
    write1h === undefined ||
    read === undefined ||
    output === undefined
  ) {
    throw new Error(`row ${String(index + 1)} of its price table is unreadable`)
  }
  const tier = OVER_TIER.exec(name)?.[1]
  return {
    model: `${family.toLowerCase()}-${version.replace('.', '-')}`,
    ...(tier === undefined
      ? {}
      : { overPromptTokens: Number(tier.replaceAll(',', '')) }),
    input,
    write5m,
    write1h,
    read,
    output,
  }
}

export function parsePriceTable(markdown: string): PriceRow[] {
  const lines = markdown.split('\n')
  const header = lines.findIndex(isHeader)
  if (header === -1) {
    throw new Error('it has no price table with the known columns')
  }
  const afterDivider = lines.slice(header + 2)
  const end = afterDivider.findIndex(line => !line.startsWith('|'))
  const rows = (end === -1 ? afterDivider : afterDivider.slice(0, end)).map(
    rowOf,
  )
  if (rows.length === 0) {
    throw new Error('its price table has no rows')
  }
  return rows
}

export function priceTableOn(markdown: string, now: number): PriceTable {
  return {
    asOf: new Date(now).toISOString().slice(0, 10),
    rows: parsePriceTable(markdown),
  }
}

function isPriceRow(value: unknown): value is PriceRow {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const over: unknown = Reflect.get(value, 'overPromptTokens')
  return (
    typeof Reflect.get(value, 'model') === 'string' &&
    (over === undefined || typeof over === 'number') &&
    PRICE_FIELDS.every(field => isPrice(Reflect.get(value, field)))
  )
}

function tableOf(stored: unknown): PriceTable | undefined {
  if (typeof stored !== 'object' || stored === null) {
    return undefined
  }
  const asOf: unknown = Reflect.get(stored, 'asOf')
  const rows: unknown = Reflect.get(stored, 'rows')
  return typeof asOf === 'string' &&
    Array.isArray(rows) &&
    rows.every(isPriceRow)
    ? { asOf, rows }
    : undefined
}

export function keptPricesOf(stored: unknown): KeptPrices | undefined {
  if (typeof stored !== 'object' || stored === null) {
    return undefined
  }
  const askedAt: unknown = Reflect.get(stored, 'askedAt')
  const table = tableOf(Reflect.get(stored, 'table'))
  return typeof askedAt === 'number'
    ? { askedAt, ...(table === undefined ? {} : { table }) }
    : undefined
}
