import {
  UsageError,
  pacificDate,
  parsePriceArgs,
  parseSpendArgs,
} from './args.js'
import { price } from './price.js'
import { spend } from './spend.js'
import type { ExtraEnv, System } from './system.js'

export interface Outcome {
  readonly code: 0 | 1 | 2
  readonly stdout: string
  readonly stderr: string
}

const USAGE = `Usage:
  gcp-cost price --service <name|ID> --match <words> [--region <region>]
                 [--limit 20] [--gcloud-config <dir>] [--quota-project <id>]
  gcp-cost spend --table <project.dataset.table> [--from YYYY-MM-DD] [--to YYYY-MM-DD]
                 [--project <id>] [--service <description>] [--by service|sku|project]
                 [--limit 20] [--max-bytes 1073741824] [--gcloud-config <dir>]`

async function childEnv(
  gcloudConfig: string | undefined,
  system: System,
): Promise<ExtraEnv> {
  if (gcloudConfig === undefined) {
    return { CLOUDSDK_CORE_DISABLE_PROMPTS: '1' }
  }
  if (!(await system.isDirectory(gcloudConfig))) {
    throw new UsageError(
      `--gcloud-config ${gcloudConfig} is not a directory. Pass the full path of an existing gcloud config folder.`,
    )
  }
  return { CLOUDSDK_CORE_DISABLE_PROMPTS: '1', CLOUDSDK_CONFIG: gcloudConfig }
}

async function answer(
  argv: readonly string[],
  system: System,
): Promise<string> {
  const [command, ...rest] = argv
  switch (command) {
    case 'price': {
      const args = parsePriceArgs(rest)
      return price(args, system, await childEnv(args.gcloudConfig, system))
    }
    case 'spend': {
      const args = parseSpendArgs(rest, pacificDate(system.nowMs()))
      return spend(args, system, await childEnv(args.gcloudConfig, system))
    }
    case undefined:
      throw new UsageError('Name a command: price or spend.')
    default:
      throw new UsageError(`Unknown command "${command}".`)
  }
}

export async function main(
  argv: readonly string[],
  system: System,
): Promise<Outcome> {
  try {
    return { code: 0, stdout: await answer(argv, system), stderr: '' }
  } catch (error) {
    if (error instanceof UsageError) {
      return { code: 2, stdout: '', stderr: `${error.message}\n\n${USAGE}\n` }
    }
    if (error instanceof Error) {
      return { code: 1, stdout: '', stderr: `${error.message}\n` }
    }
    throw error
  }
}
