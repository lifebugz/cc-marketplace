import assert from 'node:assert/strict'
import { test } from 'node:test'

import { main } from '../src/cli.js'
import type { RunResult } from '../src/system.js'
import { fakeSystem, ok } from './fake-system.js'
import type { RunCall } from './fake-system.js'

const TABLE = 'example-project.billing.export_v1'
const SPEND = ['spend', '--table', TABLE]

interface Row {
  readonly currency: string
  readonly name: string
  readonly gross: string
  readonly credits: string
  readonly total_gross: string
  readonly total_credits: string
  readonly group_count: string
}

function bq(bytes: string, rows: readonly Row[]): (call: RunCall) => RunResult {
  return call =>
    call.args.includes('--dry_run')
      ? ok(JSON.stringify({ statistics: { totalBytesProcessed: bytes } }))
      : ok(`${JSON.stringify(rows)}\n`)
}

function usd(
  name: string,
  gross: string,
  credits: string,
  groupCount = '2',
): Row {
  return {
    currency: 'USD',
    name,
    gross,
    credits,
    total_gross: '12.349678901',
    total_credits: '-2.004000001',
    group_count: groupCount,
  }
}

const TWO_SERVICES = [
  usd('Compute Engine', '12.345678901', '-2.000000001'),
  usd('Cloud Storage', '0.004', '-0.004'),
]

const COMMON = [
  '--format=json',
  '--quiet',
  '--project_id=example-project',
  'query',
  '--use_legacy_sql=false',
]
const DEFAULT_PARAMETERS = [
  '--parameter=from_date:DATE:2026-11-01',
  '--parameter=to_date:DATE:2026-11-30',
  '--parameter=row_limit:INT64:20',
]

void test('a dry run comes first, then the capped query, and cents are rounded', async () => {
  const fake = fakeSystem({ run: bq('1460824', TWO_SERVICES) })
  const outcome = await main(SPEND, fake.system)
  assert.deepEqual(outcome, {
    code: 0,
    stderr: '',
    stdout: [
      'Spend in example-project.billing.export_v1, 2026-11-01 to 2026-11-30 (US/Pacific days), by service; the query scanned 1460824 bytes',
      'USD total: net 10.35 = gross 12.35 + credits -2.00 over 2 services',
      '  net  gross  credits  service',
      '10.35  12.35    -2.00  Compute Engine',
      ' 0.00   0.00     0.00  Cloud Storage',
      '',
    ].join('\n'),
  })
  const [dryRun, query] = fake.runs
  assert.ok(dryRun !== undefined && query !== undefined)
  assert.equal(fake.runs.length, 2)
  assert.equal(dryRun.command, 'bq')
  assert.deepEqual(dryRun.args.slice(0, -1), [
    ...COMMON,
    '--dry_run',
    ...DEFAULT_PARAMETERS,
  ])
  assert.deepEqual(query.args.slice(0, -1), [
    ...COMMON,
    '--maximum_bytes_billed=1073741824',
    '--max_rows=10000',
    ...DEFAULT_PARAMETERS,
  ])
  assert.equal(query.args.at(-1), dryRun.args.at(-1))
  assert.match(
    query.args.at(-1) ?? '',
    /FROM `example-project\.billing\.export_v1`/,
  )
  assert.deepEqual(query.env, { CLOUDSDK_CORE_DISABLE_PROMPTS: '1' })
})

void test('rows rank by whole cents: net, then gross, then name', async () => {
  const fake = fakeSystem({ run: bq('10', TWO_SERVICES) })
  await main(SPEND, fake.system)
  const cents = (amount: string): string =>
    `CAST(ROUND((${amount}) * 100, 0, 'ROUND_HALF_AWAY_FROM_ZERO') AS INT64)`
  const sql = fake.runs[1]?.args.at(-1) ?? ''
  assert.ok(
    sql.includes(
      `ORDER BY ${cents('gross + credits')} DESC, ${cents('gross')} DESC, name)`,
    ),
  )
})

void test('a dry run over --max-bytes stops before the query runs', async () => {
  const fake = fakeSystem({ run: bq('2000', TWO_SERVICES) })
  const outcome = await main([...SPEND, '--max-bytes', '1000'], fake.system)
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      'The query would scan 2000 bytes, over the --max-bytes cap of 1000. Narrow the dates, or raise --max-bytes if the user agrees.\n',
  })
  assert.equal(fake.runs.length, 1)
  assert.equal(fake.runs[0]?.args.includes('--dry_run'), true)
})

void test('a table that is not three plain names is a usage error, before any call', async () => {
  for (const table of [
    'a.b',
    'x.y.z`;',
    'p.d.t;DROP',
    'example-project.billing.t`;DROP',
  ]) {
    const fake = fakeSystem({ run: bq('1', TWO_SERVICES) })
    const outcome = await main(['spend', '--table', table], fake.system)
    assert.equal(outcome.code, 2, table)
    assert.match(outcome.stderr, /^--table must be project\.dataset\.table/)
    assert.deepEqual(fake.runs, [])
  }
})

void test('an empty or unfilled --table setting asks for the table', async () => {
  for (const table of ['', '${user_config.billing_export_table}']) {
    const fake = fakeSystem({ run: bq('1', TWO_SERVICES) })
    const outcome = await main(['spend', '--table', table], fake.system)
    assert.equal(outcome.code, 2)
    assert.match(
      outcome.stderr,
      /^spend needs the billing export table: configure the plugin or pass --table/,
    )
    assert.deepEqual(fake.runs, [])
  }
})

void test('bad dates are usage errors, before any call', async () => {
  const cases = [
    ['--from', '2026-02-30'],
    ['--to', '2026-13-01'],
    ['--from', '2026-11-30', '--to', '2026-11-01'],
  ]
  for (const dates of cases) {
    const fake = fakeSystem({ run: bq('1', TWO_SERVICES) })
    const outcome = await main([...SPEND, ...dates], fake.system)
    assert.equal(outcome.code, 2, dates.join(' '))
    assert.deepEqual(fake.runs, [])
  }
})

void test('--project and --service reach bq only as parameters', async () => {
  const project = "p' OR TRUE --"
  const service = 'Compute Engine`)'
  const fake = fakeSystem({ run: bq('10', TWO_SERVICES) })
  const outcome = await main(
    [
      ...SPEND,
      '--project',
      project,
      '--service',
      service,
      '--from',
      '2026-11-28',
    ],
    fake.system,
  )
  assert.equal(outcome.code, 0)
  const args = fake.runs[1]?.args ?? []
  const sql = args.at(-1) ?? ''
  assert.ok(args.includes(`--parameter=project:STRING:${project}`))
  assert.ok(args.includes(`--parameter=service:STRING:${service}`))
  assert.ok(args.includes('--parameter=from_date:DATE:2026-11-28'))
  assert.ok(!sql.includes(project))
  assert.ok(!sql.includes(service))
  assert.match(sql, /project\.id = @project/)
  assert.match(sql, /LOWER\(service\.description\) = LOWER\(@service\)/)
  assert.match(
    outcome.stdout,
    /, project p' OR TRUE --, service "Compute Engine`\)", by service;/,
  )
})

void test('no rows is no answer', async () => {
  const outcome = await main(SPEND, fakeSystem({ run: bq('10', []) }).system)
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      'No spend in example-project.billing.export_v1 from 2026-11-01 to 2026-11-30 with these filters.\n',
  })
})

void test('each currency gets its own total line', async () => {
  const rows: Row[] = [
    {
      currency: 'EUR',
      name: 'Compute Engine',
      gross: '1.5',
      credits: '0',
      total_gross: '1.5',
      total_credits: '0',
      group_count: '1',
    },
    usd('Compute Engine', '12.345678901', '-2.000000001'),
  ]
  const outcome = await main(SPEND, fakeSystem({ run: bq('10', rows) }).system)
  const totals = outcome.stdout
    .split('\n')
    .filter(line => line.includes(' total: '))
  assert.deepEqual(totals, [
    'EUR total: net 1.50 = gross 1.50 + credits 0.00 over 1 services',
    'USD total: net 10.35 = gross 12.35 + credits -2.00 over 2 services',
  ])
})

void test('--by project prints (no project) and says how many groups are hidden', async () => {
  const rows: Row[] = [usd('(no project)', '3', '0', '3')]
  const fake = fakeSystem({ run: bq('10', rows) })
  const outcome = await main(
    [...SPEND, '--by', 'project', '--limit', '1'],
    fake.system,
  )
  assert.equal(outcome.code, 0)
  assert.deepEqual(outcome.stdout.split('\n').slice(2), [
    ' net  gross  credits  project',
    '3.00   3.00     0.00  (no project)',
    'showing 1 of 3 projects; raise --limit to see more',
    '',
  ])
  const args = fake.runs[1]?.args ?? []
  assert.ok(args.includes('--parameter=row_limit:INT64:1'))
  assert.match(
    args.at(-1) ?? '',
    /IFNULL\(project\.id, '\(no project\)'\) AS name/,
  )
})

void test('a bq query error is shown from its Error line on', async () => {
  const fake = fakeSystem({
    run: call =>
      call.args.includes('--dry_run')
        ? {
            code: 1,
            stdout:
              "Error in query string: Error processing job 'example-project:bqjob_1': Access Denied\n",
            stderr: 'RequestsDependencyWarning: noise\n',
          }
        : ok('[]'),
  })
  const outcome = await main(SPEND, fake.system)
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      "bq dry run failed with exit code 1: Error in query string: Error processing job 'example-project:bqjob_1': Access Denied\n",
  })
  assert.equal(fake.runs.length, 1)
})
