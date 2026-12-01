import { homedir } from 'node:os'
import { parseArgs } from 'node:util'

export class UsageError extends Error {}

export type Grouping = 'service' | 'sku' | 'project'

export interface PriceArgs {
  readonly service: string
  readonly words: readonly string[]
  readonly region: string | undefined
  readonly limit: number
  readonly gcloudConfig: string | undefined
  readonly quotaProject: string | undefined
}

export interface SpendArgs {
  readonly table: string
  readonly from: string
  readonly to: string
  readonly project: string | undefined
  readonly service: string | undefined
  readonly by: Grouping
  readonly limit: number
  readonly maxBytes: number
  readonly gcloudConfig: string | undefined
}

export const PROJECT_ID = '[a-z][a-z0-9-]{4,28}[a-z0-9]'
const WHOLE_PROJECT_ID = new RegExp(`^${PROJECT_ID}$`)
const DEFAULT_LIMIT = 20
const DEFAULT_MAX_BYTES = 1_073_741_824
const UNFILLED_SETTING = /^\$\{user_config\.\w+\}$/
const POSITIVE_WHOLE = /^[1-9]\d*$/
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/
const PACIFIC_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function pacificDate(nowMs: number): string {
  const parts = PACIFIC_DAY.formatToParts(nowMs)
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find(item => item.type === type)
    if (found === undefined) {
      throw new Error(`The US/Pacific date has no ${type}`)
    }
    return found.value
  }
  return `${part('year')}-${part('month')}-${part('day')}`
}

function asUsage<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

function setting(value: string | undefined): string | undefined {
  return value === undefined || value === '' || UNFILLED_SETTING.test(value)
    ? undefined
    : value
}

function gcloudConfig(value: string | undefined): string | undefined {
  const dir = setting(value)
  if (dir === '~' || dir?.startsWith('~/') === true) {
    return `${homedir()}${dir.slice(1)}`
  }
  return dir
}

function quotaProject(value: string | undefined): string | undefined {
  const project = setting(value)
  if (project !== undefined && !WHOLE_PROJECT_ID.test(project)) {
    throw new UsageError(
      `--quota-project must be a project ID, such as my-project-123, not "${project}"`,
    )
  }
  return project
}

function filter(value: string | undefined, flag: string): string | undefined {
  if (value === '') {
    throw new UsageError(`${flag} is empty`)
  }
  return value
}

function required(value: string | undefined, message: string): string {
  if (value === undefined || value === '') {
    throw new UsageError(message)
  }
  return value
}

function positive(
  value: string | undefined,
  flag: string,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback
  }
  const number = Number(value)
  if (!POSITIVE_WHOLE.test(value) || !Number.isSafeInteger(number)) {
    throw new UsageError(
      `${flag} must be a whole number above 0, not "${value}"`,
    )
  }
  return number
}

function date(value: string, flag: string): string {
  const valid =
    DATE_TEXT.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
  if (!valid) {
    throw new UsageError(`${flag} must be a date as YYYY-MM-DD, not "${value}"`)
  }
  return value
}

function grouping(value: string | undefined): Grouping {
  switch (value) {
    case undefined:
    case 'service':
      return 'service'
    case 'sku':
    case 'project':
      return value
    default:
      throw new UsageError(
        `--by must be service, sku or project, not "${value}"`,
      )
  }
}

export function parsePriceArgs(argv: readonly string[]): PriceArgs {
  const { values } = asUsage(() =>
    parseArgs({
      args: [...argv],
      strict: true,
      options: {
        service: { type: 'string' },
        match: { type: 'string' },
        region: { type: 'string' },
        limit: { type: 'string' },
        'gcloud-config': { type: 'string' },
        'quota-project': { type: 'string' },
      },
    }),
  )
  const words = required(values.match, 'price needs --match <words>')
    .split(/\s+/)
    .filter(word => word !== '')
  if (words.length === 0) {
    throw new UsageError('--match has no words')
  }
  return {
    service: required(values.service, 'price needs --service <name or ID>'),
    words,
    region: filter(values.region, '--region'),
    limit: positive(values.limit, '--limit', DEFAULT_LIMIT),
    gcloudConfig: gcloudConfig(values['gcloud-config']),
    quotaProject: quotaProject(values['quota-project']),
  }
}

export function parseSpendArgs(
  argv: readonly string[],
  today: string,
): SpendArgs {
  const { values } = asUsage(() =>
    parseArgs({
      args: [...argv],
      strict: true,
      options: {
        table: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        project: { type: 'string' },
        service: { type: 'string' },
        by: { type: 'string' },
        limit: { type: 'string' },
        'max-bytes': { type: 'string' },
        'gcloud-config': { type: 'string' },
      },
    }),
  )
  const table = setting(values.table)
  if (table === undefined) {
    throw new UsageError(
      'spend needs the billing export table: configure the plugin or pass --table project.dataset.table',
    )
  }
  const from = date(values.from ?? `${today.slice(0, 8)}01`, '--from')
  const to = date(values.to ?? today, '--to')
  if (from > to) {
    throw new UsageError(`--from ${from} is after --to ${to}`)
  }
  return {
    table,
    from,
    to,
    project: filter(values.project, '--project'),
    service: filter(values.service, '--service'),
    by: grouping(values.by),
    limit: positive(values.limit, '--limit', DEFAULT_LIMIT),
    maxBytes: positive(values['max-bytes'], '--max-bytes', DEFAULT_MAX_BYTES),
    gcloudConfig: gcloudConfig(values['gcloud-config']),
  }
}
