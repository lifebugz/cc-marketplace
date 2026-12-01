import type { PriceArgs } from './args.js'
import {
  SERVICES_URL,
  findService,
  matchesWords,
  pages,
  readServicesPage,
  readSkusPage,
  skusUrl,
} from './catalog.js'
import type { Pricing, Service, Sku } from './catalog.js'
import { exactText } from './decimal.js'
import { outputOf } from './system.js'
import type { ExtraEnv, System } from './system.js'

const MAX_HINT_REGIONS = 20

async function accessToken(system: System, env: ExtraEnv): Promise<string> {
  const result = await system.run('gcloud', ['auth', 'print-access-token'], env)
  const token = outputOf('gcloud auth print-access-token', result).trim()
  if (token === '') {
    throw new Error('gcloud auth print-access-token printed no token')
  }
  return token
}

function priceText(pricing: Pricing | undefined): string {
  if (pricing === undefined || pricing.tiers.length === 0) {
    return 'no price listed'
  }
  const tiered = pricing.tiers.length > 1
  const tiers = pricing.tiers
    .map(tier => {
      const each = `${exactText(tier.price)}/${pricing.unit}`
      return tiered ? `${each} from ${String(tier.start)}` : each
    })
    .join(', ')
  return pricing.aggregation === undefined
    ? tiers
    : `${tiers} (${pricing.aggregation})`
}

function row(sku: Sku): string {
  const regions = sku.regions.length > 0 ? `  [${sku.regions.join(', ')}]` : ''
  return `${sku.id}  ${sku.usageType}  ${priceText(sku.pricing)}  ${sku.description}${regions}`
}

function byDescription(a: Sku, b: Sku): number {
  const order = a.description.localeCompare(b.description, 'en')
  return order === 0 ? a.id.localeCompare(b.id, 'en') : order
}

function regionsHint(regions: ReadonlySet<string>): string {
  if (regions.size === 0) {
    return 'No SKU description contains all of these words. Use words from SKU descriptions, such as "E2 Instance Core".'
  }
  const sorted = [...regions].sort((a, b) => a.localeCompare(b, 'en'))
  const shown = sorted.slice(0, MAX_HINT_REGIONS).join(', ')
  const more = sorted.length - MAX_HINT_REGIONS
  const tail = more > 0 ? `, and ${String(more)} more` : ''
  return `The words match SKUs in these regions: ${shown}${tail}. Pass one of them to --region.`
}

function label(service: Service): string {
  return `${service.name} (${service.id})`
}

export async function price(
  args: PriceArgs,
  system: System,
  env: ExtraEnv,
): Promise<string> {
  const auth = {
    token: await accessToken(system, env),
    quotaProject: args.quotaProject,
  }
  const services: Service[] = []
  for await (const page of pages(
    system,
    auth,
    SERVICES_URL,
    readServicesPage,
  )) {
    services.push(...page)
  }
  const service = findService(services, args.service)
  const matches: Sku[] = []
  const wordRegions = new Set<string>()
  let read = 0
  for await (const page of pages(
    system,
    auth,
    skusUrl(service.id),
    readSkusPage,
  )) {
    read += page.length
    for (const sku of page) {
      if (!matchesWords(sku.description, args.words)) {
        continue
      }
      for (const region of sku.regions) {
        wordRegions.add(region)
      }
      if (args.region === undefined || sku.regions.includes(args.region)) {
        matches.push(sku)
      }
    }
  }
  const words = args.words.join(' ')
  const where = args.region === undefined ? '' : ` in region ${args.region}`
  if (matches.length === 0) {
    throw new Error(
      `No SKU of ${label(service)} matches "${words}"${where}; read ${String(read)} SKUs.\n${regionsHint(wordRegions)}`,
    )
  }
  const region = args.region === undefined ? '' : `, region ${args.region}`
  const header = `${label(service)}, USD list prices${region}, SKUs matching "${words}": ${String(matches.length)} of ${String(read)}`
  const rows = matches.sort(byDescription).slice(0, args.limit).map(row)
  const hidden = matches.length - rows.length
  const more =
    hidden > 0
      ? [`${String(hidden)} more; narrow --match or raise --limit`]
      : []
  return `${[header, ...rows, ...more].join('\n')}\n`
}
