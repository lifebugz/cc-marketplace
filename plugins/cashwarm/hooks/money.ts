import type { RefreshOverhead, Ttl } from '../types'

import type { PriceRow, PriceTable } from './page'
import { SHIPPED_PRICES } from './prices'

export const TTL_MS: Readonly<Record<Ttl, number>> = {
  '5m': 5 * 60 * 1000,
  '1h': 60 * 60 * 1000,
}

export interface Rates {
  readonly input: number
  readonly write5m: number
  readonly write1h: number
  readonly read: number
  readonly output: number
}

export interface Tokens {
  readonly input: number
  readonly output: number
  readonly read: number
  readonly write5m: number
  readonly write1h: number
}

const TOKENS_PER_MTOK = 1_000_000

let tables: readonly PriceTable[] = [SHIPPED_PRICES]

function namesModel(row: PriceRow, model: string): boolean {
  const at = model.indexOf(row.model)
  if (at === -1 || (at > 0 && model[at - 1] !== '-')) {
    return false
  }
  const rest = model.slice(at + row.model.length)
  return !/^\d/.test(rest) && !/^-\d{1,2}(?!\d)/.test(rest)
}

function perToken(row: PriceRow): Rates {
  return {
    input: row.input / TOKENS_PER_MTOK,
    write5m: row.write5m / TOKENS_PER_MTOK,
    write1h: row.write1h / TOKENS_PER_MTOK,
    read: row.read / TOKENS_PER_MTOK,
    output: row.output / TOKENS_PER_MTOK,
  }
}

export function usePrices(table: PriceTable): void {
  tables = [table, SHIPPED_PRICES].sort((a, b) => b.asOf.localeCompare(a.asOf))
}

function tableFor(model: string): PriceTable | undefined {
  return tables.find(table => table.rows.some(row => namesModel(row, model)))
}

export function hasPrice(model: string): boolean {
  return tableFor(model) !== undefined
}

export function pricesAsOf(model: string): string {
  return (tableFor(model) ?? tables[0] ?? SHIPPED_PRICES).asOf
}

export function ratesFor(
  model: string,
  promptTokens: number,
): Rates | undefined {
  const rows = (tableFor(model)?.rows ?? []).filter(row =>
    namesModel(row, model),
  )
  const tiers = rows
    .filter(row => promptTokens > (row.overPromptTokens ?? -1))
    .sort((a, b) => (b.overPromptTokens ?? -1) - (a.overPromptTokens ?? -1))
  const row = tiers[0]
  return row === undefined ? undefined : perToken(row)
}

export function promptTokensOf(tokens: Tokens): number {
  return tokens.input + tokens.read + tokens.write5m + tokens.write1h
}

export function costOf(rates: Rates, tokens: Tokens): number {
  return (
    tokens.input * rates.input +
    tokens.output * rates.output +
    tokens.read * rates.read +
    tokens.write5m * rates.write5m +
    tokens.write1h * rates.write1h
  )
}

export function writeRate(rates: Rates, ttl: Ttl): number {
  return ttl === '1h' ? rates.write1h : rates.write5m
}

export function refreshCost(
  rates: Rates,
  prefixTokens: number,
  overhead: RefreshOverhead,
): number {
  return (
    prefixTokens * rates.read +
    overhead.input * rates.input +
    overhead.output * rates.output
  )
}

export function coldExtra(rates: Rates, tokens: number, ttl: Ttl): number {
  return tokens * (writeRate(rates, ttl) - rates.read)
}

export function refreshCap(coldExtraUsd: number, refreshUsd: number): number {
  return refreshUsd > 0 ? Math.floor(coldExtraUsd / refreshUsd) : 0
}
