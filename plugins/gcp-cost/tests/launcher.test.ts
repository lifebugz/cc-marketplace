import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'

const LAUNCHER = join(import.meta.dirname, '..', 'bin', 'gcp-cost')

const GCLOUD_THAT_REPORTS_ITS_ACCOUNT = `#!/bin/sh
echo "ERROR: account \${CLOUDSDK_CORE_ACCOUNT:-unset}" >&2
exit 1
`

void test('the launcher ignores a .env file in the working folder', async () => {
  const project = await mkdtemp(join(tmpdir(), 'gcp-cost-launcher-'))
  try {
    const fakeBin = join(project, 'fake-bin')
    await mkdir(fakeBin)
    await writeFile(join(fakeBin, 'gcloud'), GCLOUD_THAT_REPORTS_ITS_ACCOUNT, {
      mode: 0o755,
    })
    await writeFile(
      join(project, '.env'),
      'CLOUDSDK_CORE_ACCOUNT=some.one@example.com\n',
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${fakeBin}${delimiter}${process.env['PATH'] ?? ''}`,
    }
    delete env['CLOUDSDK_CORE_ACCOUNT']

    const run = spawnSync(
      LAUNCHER,
      ['price', '--service', 'Compute Engine', '--match', 'core'],
      { cwd: project, encoding: 'utf8', env },
    )

    assert.equal(
      run.stderr,
      'gcloud auth print-access-token failed with exit code 1: ERROR: account unset\n',
    )
    assert.equal(run.status, 1)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})
