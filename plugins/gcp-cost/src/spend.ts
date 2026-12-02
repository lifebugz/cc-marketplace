import { PROJECT_ID, UsageError } from './args.js'
import type { Grouping, SpendArgs } from './args.js'
import { centsText, nanosOfDecimal } from './decimal.js'
import type { Nanos } from './decimal.js'
import { parseJson, readList, readRecord, readText } from './json.js'
import { outputOf } from './system.js'
import type { ExtraEnv, System } from './system.js'

export interface Table {
  readonly project: string
  readonly dataset: string
  readonly table: string
}

export interface SpendQuery {
  readonly sql: string
  readonly parameters: readonly string[]
}

interface SpendRow {
  readonly currency: string
  readonly name: string
  readonly gross: Nanos
  readonly credits: Nanos
  readonly totalGross: Nanos
  readonly totalCredits: Nanos
  readonly groupCount: number
}

const TABLE = new RegExp(
  `^(${PROJECT_ID})\\.([A-Za-z0-9_]{1,1024})\\.([A-Za-z0-9_]{1,1024})$`,
)
const WHOLE = /^\d+$/
const MAX_ROWS = 10_000

const GROUP_KEYS: Readonly<Record<Grouping, string>> = {
  service: 'service.description',
  sku: "CONCAT(service.description, ' / ', sku.description)",
  project: "IFNULL(project.id, '(no project)')",
}

const GROUP_NOUNS: Readonly<Record<Grouping, string>> = {
  service: 'services',
  sku: 'SKUs',
  project: 'projects',
}

export function parseTable(text: string): Table {
  const match = TABLE.exec(text)
  const [, project, dataset, table] = match ?? []
  if (project === undefined || dataset === undefined || table === undefined) {
    throw new UsageError(
      `--table must be project.dataset.table with plain names, not "${text}"`,
    )
  }
  return { project, dataset, table }
}

function wholeCents(amount: string): string {
  return `CAST(ROUND((${amount}) * 100, 0, 'ROUND_HALF_AWAY_FROM_ZERO') AS INT64)`
}

export function spendQuery(args: SpendArgs, table: Table): SpendQuery {
  const filters = [
    ...(args.project === undefined ? [] : ['AND project.id = @project']),
    ...(args.service === undefined
      ? []
      : ['AND LOWER(service.description) = LOWER(@service)']),
  ]
  const sql = [
    'WITH grouped AS (',
    '  SELECT',
    '    currency,',
    `    ${GROUP_KEYS[args.by]} AS name,`,
    '    SUM(CAST(cost AS NUMERIC)) AS gross,',
    '    SUM(IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c), 0)) AS credits',
    `  FROM \`${table.project}.${table.dataset}.${table.table}\``,
    '  WHERE _PARTITIONTIME >= TIMESTAMP(@from_date)',
    "    AND usage_start_time >= TIMESTAMP(@from_date, 'America/Los_Angeles')",
    "    AND usage_start_time < TIMESTAMP(DATE_ADD(@to_date, INTERVAL 1 DAY), 'America/Los_Angeles')",
    ...filters.map(filter => `    ${filter}`),
    '  GROUP BY currency, name',
    '), ranked AS (',
    '  SELECT',
    '    currency, name, gross, credits,',
    '    SUM(gross) OVER (PARTITION BY currency) AS total_gross,',
    '    SUM(credits) OVER (PARTITION BY currency) AS total_credits,',
    '    COUNT(*) OVER (PARTITION BY currency) AS group_count,',
    `    ROW_NUMBER() OVER (PARTITION BY currency ORDER BY ${wholeCents('gross + credits')} DESC, ${wholeCents('gross')} DESC, name) AS place`,
    '  FROM grouped',
    ')',
    'SELECT currency, name, gross, credits, total_gross, total_credits, group_count',
    'FROM ranked',
    'WHERE place <= @row_limit',
    'ORDER BY currency, place',
  ].join('\n')
  const parameters = [
    `from_date:DATE:${args.from}`,
    `to_date:DATE:${args.to}`,
    `row_limit:INT64:${String(args.limit)}`,
    ...(args.project === undefined ? [] : [`project:STRING:${args.project}`]),
    ...(args.service === undefined ? [] : [`service:STRING:${args.service}`]),
  ]
  return { sql, parameters }
}

function bqArgs(
  table: Table,
  query: SpendQuery,
  extra: readonly string[],
): string[] {
  return [
    '--format=json',
    '--quiet',
    `--project_id=${table.project}`,
    'query',
    '--use_legacy_sql=false',
    ...extra,
    ...query.parameters.map(parameter => `--parameter=${parameter}`),
    query.sql,
  ]
}

function scannedBytes(stdout: string): bigint {
  const job = readRecord(parseJson(stdout, 'The bq dry run'), 'dry run')
  const statistics = readRecord(job['statistics'], 'dry run statistics')
  const bytes = readText(
    statistics['totalBytesProcessed'],
    'dry run statistics.totalBytesProcessed',
  )
  if (!WHOLE.test(bytes)) {
    throw new Error(`The bq dry run gave "${bytes}" as the bytes it would scan`)
  }
  return BigInt(bytes)
}

function count(value: unknown, path: string): number {
  const text = readText(value, path)
  if (!WHOLE.test(text)) {
    throw new Error(`${path} is not a whole number: "${text}"`)
  }
  return Number(text)
}

function readRows(stdout: string): readonly SpendRow[] {
  return readList(parseJson(stdout, 'The bq result'), 'bq result').map(
    (value, index) => {
      const path = `row ${String(index + 1)}`
      const row = readRecord(value, path)
      const amount = (key: string): Nanos =>
        nanosOfDecimal(readText(row[key], `${path} ${key}`))
      return {
        currency: readText(row['currency'], `${path} currency`),
        name: readText(row['name'], `${path} name`),
        gross: amount('gross'),
        credits: amount('credits'),
        totalGross: amount('total_gross'),
        totalCredits: amount('total_credits'),
        groupCount: count(row['group_count'], `${path} group_count`),
      }
    },
  )
}

function header(args: SpendArgs, bytes: bigint): string {
  const filters = [
    ...(args.project === undefined ? [] : [`project ${args.project}`]),
    ...(args.service === undefined ? [] : [`service "${args.service}"`]),
  ]
  const filtered = filters.length > 0 ? `, ${filters.join(', ')}` : ''
  return `Spend in ${args.table}, ${args.from} to ${args.to} (US/Pacific days)${filtered}, by ${args.by}; the query scanned ${bytes.toString()} bytes`
}

function currencyBlock(
  rows: readonly SpendRow[],
  first: SpendRow,
  by: Grouping,
): string[] {
  const noun = GROUP_NOUNS[by]
  const net = first.totalGross + first.totalCredits
  const total = `${first.currency} total: net ${centsText(net)} = gross ${centsText(first.totalGross)} + credits ${centsText(first.totalCredits)} over ${String(first.groupCount)} ${noun}`
  const cells = rows.map(row => [
    centsText(row.gross + row.credits),
    centsText(row.gross),
    centsText(row.credits),
  ])
  const titles = ['net', 'gross', 'credits']
  const widths = titles.map((title, column) =>
    Math.max(title.length, ...cells.map(cell => cell[column]?.length ?? 0)),
  )
  const line = (values: readonly string[], name: string): string =>
    `${values.map((value, column) => value.padStart(widths[column] ?? 0)).join('  ')}  ${name}`
  const more =
    rows.length < first.groupCount
      ? [
          `showing ${String(rows.length)} of ${String(first.groupCount)} ${noun}; raise --limit to see more`,
        ]
      : []
  return [
    total,
    line(titles, by),
    ...rows.map((row, index) => line(cells[index] ?? [], row.name)),
    ...more,
  ]
}

function render(
  args: SpendArgs,
  bytes: bigint,
  rows: readonly SpendRow[],
): string {
  const byCurrency = new Map<string, SpendRow[]>()
  for (const row of rows) {
    const list = byCurrency.get(row.currency) ?? []
    list.push(row)
    byCurrency.set(row.currency, list)
  }
  const blocks = [...byCurrency.values()].flatMap(list => {
    const [first] = list
    return first === undefined ? [] : currencyBlock(list, first, args.by)
  })
  return `${[header(args, bytes), ...blocks].join('\n')}\n`
}

export async function spend(
  args: SpendArgs,
  system: System,
  env: ExtraEnv,
): Promise<string> {
  const table = parseTable(args.table)
  const query = spendQuery(args, table)
  const dryRun = await system.run(
    'bq',
    bqArgs(table, query, ['--dry_run']),
    env,
  )
  const bytes = scannedBytes(outputOf('bq dry run', dryRun))
  if (bytes > BigInt(args.maxBytes)) {
    throw new Error(
      `The query would scan ${bytes.toString()} bytes, over the --max-bytes cap of ${String(args.maxBytes)}. Narrow the dates, or raise --max-bytes if the user agrees.`,
    )
  }
  const result = await system.run(
    'bq',
    bqArgs(table, query, [
      `--maximum_bytes_billed=${String(args.maxBytes)}`,
      `--max_rows=${String(MAX_ROWS)}`,
    ]),
    env,
  )
  const rows = readRows(outputOf('bq query', result))
  if (rows.length === 0) {
    throw new Error(
      `No spend in ${args.table} from ${args.from} to ${args.to} with these filters.`,
    )
  }
  return render(args, bytes, rows)
}
