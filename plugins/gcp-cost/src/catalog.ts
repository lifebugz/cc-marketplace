import { nanosOfMoney } from './decimal.js'
import type { Nanos } from './decimal.js'
import {
  isRecord,
  parseJson,
  readOptionalList,
  readOptionalNumber,
  readOptionalText,
  readRecord,
  readText,
} from './json.js'
import type { HttpResponse, System } from './system.js'

export interface Service {
  readonly id: string
  readonly name: string
}

export interface Tier {
  readonly start: number
  readonly price: Nanos
}

export interface Pricing {
  readonly unit: string
  readonly tiers: readonly Tier[]
  readonly aggregation: string | undefined
}

export interface Sku {
  readonly id: string
  readonly description: string
  readonly usageType: string
  readonly regions: readonly string[]
  readonly pricing: Pricing | undefined
}

export interface Page<T> {
  readonly items: readonly T[]
  readonly next: string | undefined
}

export interface CatalogAuth {
  readonly token: string
  readonly quotaProject: string | undefined
}

const API = 'https://cloudbilling.googleapis.com/v1'
const PAGE_SIZE = 5000
const MAX_CANDIDATES = 10
const TOO_MANY_REQUESTS = 429
const SHARED_QUOTA_NOTE =
  "These calls carry no quota project, so they count against the gcloud CLI's shared quota project, which every gcloud user shares. Others may have used it up. Wait a minute and try once more, or pass --quota-project with a project of yours that has the Cloud Billing API enabled."

export const SERVICES_URL = `${API}/services?pageSize=${String(PAGE_SIZE)}`

export function skusUrl(serviceId: string): string {
  return `${API}/services/${encodeURIComponent(serviceId)}/skus?pageSize=${String(PAGE_SIZE)}`
}

function nextToken(
  page: Readonly<Record<string, unknown>>,
): string | undefined {
  const token = readOptionalText(page['nextPageToken'], 'nextPageToken')
  return token === '' ? undefined : token
}

export function readServicesPage(body: string): Page<Service> {
  const page = readRecord(parseJson(body, 'The services page'), 'services page')
  const items = readOptionalList(page['services'], 'services').map(
    (value, index) => {
      const service = readRecord(value, `services[${String(index)}]`)
      return {
        id: readText(
          service['serviceId'],
          `services[${String(index)}].serviceId`,
        ),
        name: readText(
          service['displayName'],
          `services[${String(index)}].displayName`,
        ),
      }
    },
  )
  return { items, next: nextToken(page) }
}

function readTier(value: unknown, path: string, skuId: string): Tier {
  const tier = readRecord(value, path)
  const unitPrice = readRecord(tier['unitPrice'], `${path}.unitPrice`)
  const currency = readText(
    unitPrice['currencyCode'],
    `${path}.unitPrice.currencyCode`,
  )
  if (currency !== 'USD') {
    throw new Error(`SKU ${skuId} is priced in ${currency}, not USD`)
  }
  return {
    start:
      readOptionalNumber(
        tier['startUsageAmount'],
        `${path}.startUsageAmount`,
      ) ?? 0,
    price: nanosOfMoney(
      readOptionalText(unitPrice['units'], `${path}.unitPrice.units`),
      readOptionalNumber(unitPrice['nanos'], `${path}.unitPrice.nanos`),
    ),
  }
}

function readAggregation(value: unknown, path: string): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const info = readRecord(value, path)
  const level = readText(info['aggregationLevel'], `${path}.aggregationLevel`)
  const interval = readText(
    info['aggregationInterval'],
    `${path}.aggregationInterval`,
  )
  return `per ${level}, ${interval}`
}

function readPricing(
  values: readonly unknown[],
  path: string,
  skuId: string,
): Pricing | undefined {
  if (values.length === 0) {
    return undefined
  }
  const info = readRecord(values[0], `${path}[0]`)
  const expression = readRecord(
    info['pricingExpression'],
    `${path}[0].pricingExpression`,
  )
  const tiersPath = `${path}[0].pricingExpression.tieredRates`
  return {
    unit: readText(
      expression['usageUnit'],
      `${path}[0].pricingExpression.usageUnit`,
    ),
    tiers: readOptionalList(expression['tieredRates'], tiersPath).map(
      (tier, index) => readTier(tier, `${tiersPath}[${String(index)}]`, skuId),
    ),
    aggregation: readAggregation(
      info['aggregationInfo'],
      `${path}[0].aggregationInfo`,
    ),
  }
}

export function readSkusPage(body: string): Page<Sku> {
  const page = readRecord(parseJson(body, 'The SKUs page'), 'SKUs page')
  const items = readOptionalList(page['skus'], 'skus').map((value, index) => {
    const path = `skus[${String(index)}]`
    const sku = readRecord(value, path)
    const id = readText(sku['skuId'], `${path}.skuId`)
    const category = readRecord(sku['category'], `${path}.category`)
    return {
      id,
      description: readText(sku['description'], `${path}.description`),
      usageType: readText(category['usageType'], `${path}.category.usageType`),
      regions: readOptionalList(
        sku['serviceRegions'],
        `${path}.serviceRegions`,
      ).map((region, at) =>
        readText(region, `${path}.serviceRegions[${String(at)}]`),
      ),
      pricing: readPricing(
        readOptionalList(sku['pricingInfo'], `${path}.pricingInfo`),
        `${path}.pricingInfo`,
        id,
      ),
    }
  })
  return { items, next: nextToken(page) }
}

function apiMessage(body: string): string {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return body.trim().slice(0, 300)
  }
  const error = isRecord(json) ? json['error'] : undefined
  return isRecord(error) && typeof error['message'] === 'string'
    ? error['message']
    : body.trim().slice(0, 300)
}

function apiError(response: HttpResponse, auth: CatalogAuth): string {
  const answer = `The Cloud Billing Catalog API answered HTTP ${String(response.status)}: ${apiMessage(response.body)}`
  return response.status === TOO_MANY_REQUESTS &&
    auth.quotaProject === undefined
    ? `${answer}\n${SHARED_QUOTA_NOTE}`
    : answer
}

function headersOf(auth: CatalogAuth): Readonly<Record<string, string>> {
  const authorization = { Authorization: `Bearer ${auth.token}` }
  return auth.quotaProject === undefined
    ? authorization
    : { ...authorization, 'x-goog-user-project': auth.quotaProject }
}

export async function* pages<T>(
  system: System,
  auth: CatalogAuth,
  url: string,
  read: (body: string) => Page<T>,
): AsyncGenerator<readonly T[]> {
  const headers = headersOf(auth)
  let pageToken: string | undefined
  do {
    const target =
      pageToken === undefined
        ? url
        : `${url}&pageToken=${encodeURIComponent(pageToken)}`
    const response = await system.get(target, headers)
    if (response.status !== 200) {
      throw new Error(apiError(response, auth))
    }
    const page = read(response.body)
    yield page.items
    pageToken = page.next
  } while (pageToken !== undefined)
}

function candidates(services: readonly Service[]): string {
  const shown = services
    .slice(0, MAX_CANDIDATES)
    .map(service => `  ${service.name} (${service.id})`)
  const more = services.length - shown.length
  return [...shown, ...(more > 0 ? [`  and ${String(more)} more`] : [])].join(
    '\n',
  )
}

export function findService(
  services: readonly Service[],
  query: string,
): Service {
  const byId = services.find(service => service.id === query.toUpperCase())
  if (byId !== undefined) {
    return byId
  }
  const wanted = query.toLowerCase()
  const exact = services.filter(
    service => service.name.toLowerCase() === wanted,
  )
  const found =
    exact.length > 0
      ? exact
      : services.filter(service => service.name.toLowerCase().includes(wanted))
  const [first] = found
  if (first === undefined) {
    throw new Error(
      `No Cloud Billing service has the ID or a name containing "${query}".`,
    )
  }
  if (found.length > 1) {
    throw new Error(
      `"${query}" matches ${String(found.length)} services. Pass one name or ID:\n${candidates(found)}`,
    )
  }
  return first
}

export function matchesWords(
  description: string,
  words: readonly string[],
): boolean {
  const text = description.toLowerCase()
  return words.every(word => text.includes(word.toLowerCase()))
}
