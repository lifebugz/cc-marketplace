import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SERVICES_URL, skusUrl } from '../src/catalog.js'
import { main } from '../src/cli.js'
import type { HttpResponse } from '../src/system.js'
import { fakeSystem } from './fake-system.js'
import type { FakeScript } from './fake-system.js'

const COMPUTE = '6F81-5844-456A'
const STORAGE = '95FF-2EF5-5EA1'

function json(value: unknown): HttpResponse {
  return { status: 200, body: JSON.stringify(value) }
}

function usd(units: string | undefined, nanos: number | undefined): unknown {
  return { currencyCode: 'USD', units, nanos }
}

function sku(
  id: string,
  description: string,
  usageType: string,
  regions: readonly string[],
  pricingInfo: readonly unknown[],
): unknown {
  return {
    name: `services/${COMPUTE}/skus/${id}`,
    skuId: id,
    description,
    category: { serviceDisplayName: 'Compute Engine', usageType },
    serviceRegions: regions,
    pricingInfo,
  }
}

function hourly(price: unknown): unknown[] {
  return [
    {
      pricingExpression: {
        usageUnit: 'h',
        tieredRates: [{ startUsageAmount: 0, unitPrice: price }],
      },
    },
  ]
}

const PAGE_1 = {
  skus: [
    sku(
      'AAAA-0000-0001',
      'E2 Instance Core running in Virginia',
      'OnDemand',
      ['us-east4'],
      hourly(usd('0', 24567450)),
    ),
    sku(
      'AAAA-0000-0002',
      'Spot Preemptible E2 Instance Core running in Virginia',
      'Preemptible',
      ['us-east4'],
      hourly(usd(undefined, 7000000)),
    ),
    sku(
      'AAAA-0000-0003',
      'E2 Instance Core running in Iowa',
      'OnDemand',
      ['us-central1'],
      hourly(usd('0', 21811590)),
    ),
  ],
  nextPageToken: 'page-2',
}

const PAGE_2 = {
  skus: [
    sku(
      'AAAA-0000-0004',
      'Standard Storage US Multi-region',
      'OnDemand',
      ['us'],
      [
        {
          pricingExpression: {
            usageUnit: 'GiBy.mo',
            tieredRates: [
              { unitPrice: { currencyCode: 'USD' } },
              { startUsageAmount: 1, unitPrice: usd('0', 26000000) },
            ],
          },
          aggregationInfo: {
            aggregationLevel: 'ACCOUNT',
            aggregationInterval: 'MONTHLY',
            aggregationCount: 1,
          },
        },
      ],
    ),
    sku(
      'AAAA-0000-0005',
      'E2 Instance Core premium running in Virginia',
      'OnDemand',
      ['us-east4'],
      hourly(usd('1', 500000000)),
    ),
    sku(
      'AAAA-0000-0006',
      'E2 Instance Core reserved running in Virginia',
      'Commit1Yr',
      ['us-east4'],
      [],
    ),
  ],
  nextPageToken: '',
}

const CATALOG: Readonly<Record<string, HttpResponse>> = {
  [SERVICES_URL]: json({
    services: [
      { serviceId: COMPUTE, displayName: 'Compute Engine' },
      { serviceId: STORAGE, displayName: 'Cloud Storage' },
      { serviceId: '0000-0000-000A', displayName: 'Cloud Storage for Example' },
    ],
  }),
  [skusUrl(COMPUTE)]: json(PAGE_1),
  [`${skusUrl(COMPUTE)}&pageToken=page-2`]: json(PAGE_2),
  [skusUrl(STORAGE)]: json({
    skus: [
      sku(
        'BBBB-0000-0001',
        'Standard Storage Iowa',
        'OnDemand',
        ['us-central1'],
        [],
      ),
    ],
  }),
}

const E2_EAST = [
  'price',
  '--service',
  'Compute Engine',
  '--region',
  'us-east4',
  '--match',
  'e2 instance core',
]

void test('prints the matching SKUs of both pages, sorted by description', async () => {
  const fake = fakeSystem({ responses: CATALOG })
  const outcome = await main(E2_EAST, fake.system)
  assert.deepEqual(outcome, {
    code: 0,
    stderr: '',
    stdout: [
      'Compute Engine (6F81-5844-456A), USD list prices, region us-east4, SKUs matching "e2 instance core": 4 of 6',
      'AAAA-0000-0005  OnDemand  1.5/h  E2 Instance Core premium running in Virginia  [us-east4]',
      'AAAA-0000-0006  Commit1Yr  no price listed  E2 Instance Core reserved running in Virginia  [us-east4]',
      'AAAA-0000-0001  OnDemand  0.02456745/h  E2 Instance Core running in Virginia  [us-east4]',
      'AAAA-0000-0002  Preemptible  0.007/h  Spot Preemptible E2 Instance Core running in Virginia  [us-east4]',
      '',
    ].join('\n'),
  })
  assert.deepEqual(fake.gets, [
    SERVICES_URL,
    skusUrl(COMPUTE),
    `${skusUrl(COMPUTE)}&pageToken=page-2`,
  ])
  assert.deepEqual(fake.runs, [
    {
      command: 'gcloud',
      args: ['auth', 'print-access-token'],
      env: { CLOUDSDK_CORE_DISABLE_PROMPTS: '1' },
    },
  ])
})

void test('finds a service by ID and prints tiers and the aggregation', async () => {
  const outcome = await main(
    [
      'price',
      '--service',
      '6f81-5844-456a',
      '--match',
      'standard storage',
      '--region',
      'us',
    ],
    fakeSystem({ responses: CATALOG }).system,
  )
  assert.equal(outcome.code, 0)
  assert.equal(
    outcome.stdout.split('\n')[1],
    'AAAA-0000-0004  OnDemand  0/GiBy.mo from 0, 0.026/GiBy.mo from 1 (per ACCOUNT, MONTHLY)  Standard Storage US Multi-region  [us]',
  )
})

void test('an exact service name wins over names that contain it', async () => {
  const fake = fakeSystem({ responses: CATALOG })
  const outcome = await main(
    ['price', '--service', 'cloud storage', '--match', 'standard'],
    fake.system,
  )
  assert.equal(outcome.code, 0)
  assert.match(
    outcome.stdout,
    /^Cloud Storage \(95FF-2EF5-5EA1\), USD list prices, SKUs matching "standard": 1 of 1\n/,
  )
  assert.equal(fake.gets[1], skusUrl(STORAGE))
})

void test('a name that several services contain lists them and reads no SKUs', async () => {
  const fake = fakeSystem({ responses: CATALOG })
  const outcome = await main(
    ['price', '--service', 'storage', '--match', 'standard'],
    fake.system,
  )
  assert.equal(outcome.code, 1)
  assert.equal(
    outcome.stderr,
    '"storage" matches 2 services. Pass one name or ID:\n  Cloud Storage (95FF-2EF5-5EA1)\n  Cloud Storage for Example (0000-0000-000A)\n',
  )
  assert.deepEqual(fake.gets, [SERVICES_URL])
})

void test('no match in the region names the regions where the words match', async () => {
  const outcome = await main(
    [
      'price',
      '--service',
      'Compute Engine',
      '--region',
      'europe-west1',
      '--match',
      'E2 Instance Core',
    ],
    fakeSystem({ responses: CATALOG }).system,
  )
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      'No SKU of Compute Engine (6F81-5844-456A) matches "E2 Instance Core" in region europe-west1; read 6 SKUs.\n' +
      'The words match SKUs in these regions: us-central1, us-east4. Pass one of them to --region.\n',
  })
})

void test('--limit cuts the rows and says how many are left', async () => {
  const outcome = await main(
    [...E2_EAST, '--limit', '2'],
    fakeSystem({ responses: CATALOG }).system,
  )
  const lines = outcome.stdout.trimEnd().split('\n')
  assert.equal(lines.length, 4)
  assert.equal(lines[3], '2 more; narrow --match or raise --limit')
})

void test('--gcloud-config becomes CLOUDSDK_CONFIG for gcloud', async () => {
  const fake = fakeSystem({ responses: CATALOG, directories: ['/cfg/team'] })
  const outcome = await main(
    [...E2_EAST, '--gcloud-config', '/cfg/team'],
    fake.system,
  )
  assert.equal(outcome.code, 0)
  assert.deepEqual(fake.runs[0]?.env, {
    CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
    CLOUDSDK_CONFIG: '/cfg/team',
  })
})

void test('a leading ~ in --gcloud-config is the home folder', async () => {
  const dir = join(homedir(), 'cfg')
  const fake = fakeSystem({ responses: CATALOG, directories: [dir] })
  await main([...E2_EAST, '--gcloud-config', '~/cfg'], fake.system)
  assert.equal(fake.runs[0]?.env['CLOUDSDK_CONFIG'], dir)
})

void test('a missing --gcloud-config folder is a usage error, before any call', async () => {
  const fake = fakeSystem({ responses: CATALOG })
  const outcome = await main(
    [...E2_EAST, '--gcloud-config', '/cfg/missing'],
    fake.system,
  )
  assert.equal(outcome.code, 2)
  assert.match(
    outcome.stderr,
    /^--gcloud-config \/cfg\/missing is not a directory/,
  )
  assert.deepEqual(fake.gets, [])
  assert.deepEqual(fake.runs, [])
})

void test('an empty or unfilled --gcloud-config setting leaves CLOUDSDK_CONFIG unset', async () => {
  for (const value of ['', '${user_config.gcloud_config_dir}']) {
    const fake = fakeSystem({ responses: CATALOG })
    const outcome = await main(
      [...E2_EAST, '--gcloud-config', value],
      fake.system,
    )
    assert.equal(outcome.code, 0)
    assert.deepEqual(fake.runs[0]?.env, { CLOUDSDK_CORE_DISABLE_PROMPTS: '1' })
  }
})

void test('--quota-project names that project on every Catalog call', async () => {
  const fake = fakeSystem({ responses: CATALOG })
  const outcome = await main(
    [...E2_EAST, '--quota-project', 'my-project-1'],
    fake.system,
  )
  assert.equal(outcome.code, 0)
  assert.equal(fake.headersSent.length, 3)
  for (const headers of fake.headersSent) {
    assert.deepEqual(headers, {
      Authorization: 'Bearer test-token',
      'x-goog-user-project': 'my-project-1',
    })
  }
})

void test('no, an empty or an unfilled --quota-project names no project', async () => {
  for (const flags of [
    [],
    ['--quota-project', ''],
    ['--quota-project', '${user_config.quota_project}'],
  ]) {
    const fake = fakeSystem({ responses: CATALOG })
    const outcome = await main([...E2_EAST, ...flags], fake.system)
    assert.equal(outcome.code, 0)
    for (const headers of fake.headersSent) {
      assert.deepEqual(headers, { Authorization: 'Bearer test-token' })
    }
  }
})

void test('a --quota-project that is not a project ID is a usage error, before any call', async () => {
  for (const value of ['My_Project', 'abc', 'my-project-1\r\nx-evil: 1']) {
    const fake = fakeSystem({ responses: CATALOG })
    const outcome = await main(
      [...E2_EAST, '--quota-project', value],
      fake.system,
    )
    assert.equal(outcome.code, 2, value)
    assert.match(outcome.stderr, /^--quota-project must be a project ID/)
    assert.deepEqual(fake.gets, [])
    assert.deepEqual(fake.runs, [])
  }
})

void test('an API error ends with its message', async () => {
  const fake = fakeSystem({
    responses: {
      [SERVICES_URL]: {
        status: 403,
        body: JSON.stringify({
          error: { code: 403, message: 'Permission denied on resource.' },
        }),
      },
    },
  })
  const outcome = await main(E2_EAST, fake.system)
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      'The Cloud Billing Catalog API answered HTTP 403: Permission denied on resource.\n',
  })
})

const TOO_MANY: FakeScript = {
  responses: {
    [SERVICES_URL]: {
      status: 429,
      body: JSON.stringify({
        error: { code: 429, message: 'Quota exceeded.' },
      }),
    },
  },
}

void test('HTTP 429 without a quota project says the shared gcloud quota is used up', async () => {
  const outcome = await main(E2_EAST, fakeSystem(TOO_MANY).system)
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      'The Cloud Billing Catalog API answered HTTP 429: Quota exceeded.\n' +
      "These calls carry no quota project, so they count against the gcloud CLI's shared quota project, which every gcloud user shares. Others may have used it up. Wait a minute and try once more, or pass --quota-project with a project of yours that has the Cloud Billing API enabled.\n",
  })
})

void test('HTTP 429 with a quota project is the limit of that project', async () => {
  const outcome = await main(
    [...E2_EAST, '--quota-project', 'my-project-1'],
    fakeSystem(TOO_MANY).system,
  )
  assert.deepEqual(outcome, {
    code: 1,
    stdout: '',
    stderr:
      'The Cloud Billing Catalog API answered HTTP 429: Quota exceeded.\n',
  })
})

void test('a gcloud failure shows its error from the ERROR line on', async () => {
  const script: FakeScript = {
    responses: CATALOG,
    run: () => ({
      code: 1,
      stdout: '',
      stderr:
        'site-packages/requests/__init__.py:103: RequestsDependencyWarning: noise\n' +
        'ERROR: (gcloud.auth.print-access-token) You do not currently have an active account selected.\n' +
        'Please run:\n\n  $ gcloud auth login\n',
    }),
  }
  const fake = fakeSystem(script)
  const outcome = await main(E2_EAST, fake.system)
  assert.equal(outcome.code, 1)
  assert.equal(
    outcome.stderr,
    'gcloud auth print-access-token failed with exit code 1: ERROR: (gcloud.auth.print-access-token) You do not currently have an active account selected.\nPlease run:\n\n  $ gcloud auth login\n',
  )
  assert.deepEqual(fake.gets, [])
})

void test('a price in another currency is an error', async () => {
  const outcome = await main(
    E2_EAST,
    fakeSystem({
      responses: {
        ...CATALOG,
        [skusUrl(COMPUTE)]: json({
          skus: [
            sku(
              'AAAA-0000-0009',
              'E2 Instance Core',
              'OnDemand',
              ['us-east4'],
              hourly({ currencyCode: 'EUR', nanos: 1 }),
            ),
          ],
        }),
      },
    }).system,
  )
  assert.equal(outcome.code, 1)
  assert.equal(outcome.stderr, 'SKU AAAA-0000-0009 is priced in EUR, not USD\n')
})

void test('price without --service is a usage error, before any call', async () => {
  const fake = fakeSystem({ responses: CATALOG })
  const outcome = await main(['price', '--match', 'e2'], fake.system)
  assert.equal(outcome.code, 2)
  assert.match(outcome.stderr, /^price needs --service <name or ID>\n\nUsage:/)
  assert.deepEqual(fake.gets, [])
  assert.deepEqual(fake.runs, [])
})
