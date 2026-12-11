import type { PromptCacheChange, PromptCacheMissCause } from 'claude-code'

import type {
  GapRecord,
  HaltReason,
  RefreshOverhead,
  Track,
  Ttl,
} from '../types'

import type { Rates, Tokens } from './money'
import {
  TTL_MS,
  coldExtra,
  costOf,
  promptTokensOf,
  ratesFor,
  refreshCap,
  refreshCost,
} from './money'
import type { Gap, Settings } from './plan'
import { lateAt, replay } from './plan'
import { NO_GAP, WARM_SHARE, isWarmRead, outcomeOf } from './stats'

export interface MainResponse {
  readonly at: number
  readonly model: string
  readonly tokens: Tokens
  readonly ttl: Ttl | null
  readonly causes: readonly string[] | null
}

export type ForkReply =
  'answered' | 'api-error' | 'aborted' | 'nothing-to-fork' | 'threw'

export interface RefreshResult {
  readonly startedAt: number
  readonly endedAt: number
  readonly reply: ForkReply
  readonly tokens: Tokens
  readonly ledgerUsd: number
}

export type RefreshOutcome =
  'warm' | 'miss' | 'retry' | 'error' | 'unavailable' | 'overtaken'

export interface Refreshed {
  readonly track: Track
  readonly outcome: RefreshOutcome
  readonly usd: number
}

export interface Settled {
  readonly track: Track
  readonly closed: GapRecord | null
}

export type Refusal =
  'cold' | 'gone' | 'unfinished' | 'single' | 'busy' | 'fresh' | 'nothing'

export const DEFAULT_OVERHEAD: RefreshOverhead = { input: 50, output: 200 }
export const MAX_FAILURES = 3
export const FRESH_MS = 60 * 1000
export const NO_TOKENS: Tokens = {
  input: 0,
  output: 0,
  read: 0,
  write5m: 0,
  write1h: 0,
}
const NOT_A_CHANGE: ReadonlySet<string> = new Set<
  Exclude<PromptCacheMissCause, PromptCacheChange>
>(['ttl_expired_5m', 'ttl_expired_1h', 'likely_server_side', 'unknown'])

function isChangeMiss(causes: readonly string[] | null): boolean {
  return causes?.some(cause => !NOT_A_CHANGE.has(cause)) === true
}

function cachedOf(tokens: Tokens): number {
  return tokens.read + tokens.write5m + tokens.write1h
}

function ratesOf(track: Track): Rates | undefined {
  return ratesFor(track.model, track.prefixTokens)
}

export function canFork(track: Track): boolean {
  return (
    track.forkPrefixTokens > 0 &&
    track.forkPrefixTokens >= WARM_SHARE * track.prefixTokens
  )
}

function haltOf(track: Track, rates: Rates | undefined): HaltReason | null {
  if (track.halt !== null) {
    return track.halt
  }
  if (rates === undefined) {
    return 'no-price'
  }
  return canFork(track) ? null : 'unfinished'
}

export function refreshUsd(track: Track): number {
  const rates = ratesOf(track)
  return rates === undefined
    ? 0
    : refreshCost(rates, track.forkPrefixTokens, track.overhead)
}

export function coldUsd(track: Track): number {
  const rates = ratesOf(track)
  return rates === undefined || track.ttl === null
    ? 0
    : coldExtra(rates, track.prefixTokens, track.ttl)
}

export function gapOf(track: Track): Gap | undefined {
  if (track.ttl === null || track.prefixTokens === 0) {
    return undefined
  }
  const halt = haltOf(track, ratesOf(track))
  const coldExtraUsd = coldUsd(track)
  return {
    ttl: track.ttl,
    lastRequestAt: track.lastRequestAt,
    lastWarmAt: track.lastWarmAt,
    refreshes: track.open.refreshes,
    cap: refreshCap(coldExtraUsd, refreshUsd(track)),
    coldExtraUsd,
    retryAt: track.retryAt,
    ...(halt === null ? {} : { halt }),
  }
}

export function refusalNow(
  track: Track | null,
  now: number,
  isBusy: boolean,
): Refusal | null {
  if (isBusy) {
    return 'busy'
  }
  const gap = track === null ? undefined : gapOf(track)
  if (track === null || gap === undefined) {
    return 'nothing'
  }
  if (now >= lateAt(gap)) {
    return 'cold'
  }
  if (track.halt === 'miss') {
    return 'gone'
  }
  if (!canFork(track)) {
    return 'unfinished'
  }
  if (track.requests === 1) {
    return 'single'
  }
  return now - track.lastWarmAt < FRESH_MS ? 'fresh' : null
}

function closedBy(
  previous: Track,
  response: MainResponse,
  settings: Settings,
): GapRecord | null {
  const gap = gapOf(previous)
  if (gap === undefined) {
    return null
  }
  const ttlMs = TTL_MS[gap.ttl]
  const elapsedMs = response.at - previous.lastRequestAt
  const read = response.tokens.read
  const sent = promptTokensOf(response.tokens)
  const prefixTokens = previous.isPrefixStale ? sent : previous.prefixTokens
  const rates = ratesFor(response.model, sent)
  if (previous.open.refreshes > 0) {
    const outcome = outcomeOf({
      elapsedMs,
      ttlMs,
      prefixTokens,
      readTokens: read,
      wasExpectedWarm:
        previous.halt === null && response.at < previous.lastWarmAt + ttlMs,
    })
    const hasPaid = outcome === 'paid' && rates !== undefined
    return {
      ...previous.open,
      at: response.at,
      outcome,
      savedUsd: hasPaid ? coldExtra(rates, read, gap.ttl) : 0,
      savedTokens: hasPaid ? read : 0,
      ...(outcome === 'cold' && response.causes !== null
        ? { causes: response.causes }
        : {}),
    }
  }
  const isColdReturn = elapsedMs > ttlMs && !isWarmRead(read, prefixTokens)
  const isMissed = isColdReturn && !isChangeMiss(response.causes)
  if (settings.isEnabled || !isMissed || rates === undefined) {
    return null
  }
  const fresh: Gap = {
    ttl: gap.ttl,
    lastRequestAt: gap.lastRequestAt,
    lastWarmAt: gap.lastRequestAt,
    refreshes: 0,
    cap: gap.cap,
    coldExtraUsd: gap.coldExtraUsd,
    retryAt: 0,
    ...(gap.halt === undefined ? {} : { halt: gap.halt }),
  }
  const would = replay(fresh, settings, response.at)
  const offExtraUsd = coldExtra(
    rates,
    Math.max(0, prefixTokens - read),
    gap.ttl,
  )
  const offCostUsd = would.refreshes * refreshUsd(previous)
  return {
    ...NO_GAP,
    startedAt: previous.lastRequestAt,
    at: response.at,
    outcome: 'off',
    offExtraUsd,
    offRefreshes: would.refreshes,
    offCostUsd,
    offNetUsd: (would.isWarmAtReturn ? offExtraUsd : 0) - offCostUsd,
  }
}

function requestsAfter(previous: Track | undefined): Pick<Track, 'requests'> {
  if (previous === undefined) {
    return { requests: 1 }
  }
  return previous.requests === undefined
    ? {}
    : { requests: previous.requests + 1 }
}

export function afterMain(
  previous: Track | undefined,
  response: MainResponse,
  settings: Settings,
): Settled {
  const tokens = response.tokens
  const track: Track = {
    model: response.model,
    ttl: response.ttl ?? previous?.ttl ?? null,
    prefixTokens: tokens.read + tokens.write5m + tokens.write1h,
    forkPrefixTokens: previous?.forkPrefixTokens ?? 0,
    lastRequestAt: response.at,
    lastWarmAt: response.at,
    failures: 0,
    retryAt: 0,
    halt: null,
    overhead: previous?.overhead ?? DEFAULT_OVERHEAD,
    samples: previous?.samples ?? 0,
    open: { ...NO_GAP, startedAt: response.at, at: response.at },
    pendingSince: null,
    isPrefixStale: false,
    ...requestsAfter(previous),
  }
  return {
    track,
    closed:
      previous === undefined ? null : closedBy(previous, response, settings),
  }
}

export function afterTurn(track: Track): Track {
  return { ...track, forkPrefixTokens: track.prefixTokens }
}

export function afterRewind(track: Track): Track {
  return { ...track, isPrefixStale: true }
}

export function abandoned(track: Track): GapRecord | null {
  return track.open.refreshes > 0 ? { ...track.open, outcome: 'none' } : null
}

function averaged(track: Track, tokens: Tokens): RefreshOverhead {
  const count = track.samples
  return {
    input: (track.overhead.input * count + tokens.input) / (count + 1),
    output: (track.overhead.output * count + tokens.output) / (count + 1),
  }
}

function billed(track: Track, result: RefreshResult, usd: number): GapRecord {
  const tokens = promptTokensOf(result.tokens) + result.tokens.output
  return {
    ...track.open,
    at: result.endedAt,
    refreshes: track.open.refreshes + (tokens > 0 ? 1 : 0),
    spentUsd: track.open.spentUsd + usd,
    refreshTokens: track.open.refreshTokens + tokens,
    ledgerUsd: track.open.ledgerUsd + result.ledgerUsd,
  }
}

function failed(track: Track, result: RefreshResult, open: GapRecord): Track {
  const failures = track.failures + 1
  const gap = gapOf(track)
  const triesLeft = MAX_FAILURES - failures
  const lastChance = gap === undefined ? result.endedAt : lateAt(gap)
  return {
    ...track,
    open,
    failures,
    halt:
      failures >= MAX_FAILURES || result.endedAt >= lastChance
        ? 'error'
        : track.halt,
    retryAt:
      result.endedAt +
      Math.max(0, lastChance - result.endedAt) / (triesLeft + 1),
    pendingSince: null,
  }
}

function refreshPrefixOf(track: Track, tokens: Tokens): number {
  return track.isPrefixStale ? cachedOf(tokens) : track.forkPrefixTokens
}

function hasReadPrefix(track: Track, tokens: Tokens): boolean {
  const prefix = refreshPrefixOf(track, tokens)
  const written = tokens.write5m + tokens.write1h
  return isWarmRead(tokens.read, prefix) && written < WARM_SHARE * prefix
}

export function afterRefresh(track: Track, result: RefreshResult): Refreshed {
  const rates = ratesOf(track)
  const usd = rates === undefined ? 0 : costOf(rates, result.tokens)
  const open = billed(track, result, usd)
  if (track.lastRequestAt > result.startedAt) {
    return {
      track: { ...track, open, pendingSince: null },
      outcome: 'overtaken',
      usd,
    }
  }
  if (result.reply === 'nothing-to-fork') {
    return {
      track: { ...track, halt: 'unavailable', pendingSince: null },
      outcome: 'unavailable',
      usd: 0,
    }
  }
  if (result.reply !== 'answered') {
    const next = failed(track, result, open)
    return {
      track: next,
      outcome: next.halt === 'error' ? 'error' : 'retry',
      usd,
    }
  }
  if (!hasReadPrefix(track, result.tokens)) {
    return {
      track: {
        ...track,
        open: { ...open, misses: open.misses + 1, missUsd: open.missUsd + usd },
        halt: 'miss',
        pendingSince: null,
      },
      outcome: 'miss',
      usd,
    }
  }
  const prefix = refreshPrefixOf(track, result.tokens)
  return {
    track: {
      ...track,
      prefixTokens: track.isPrefixStale ? prefix : track.prefixTokens,
      forkPrefixTokens: prefix,
      isPrefixStale: false,
      open,
      lastWarmAt: result.startedAt,
      failures: 0,
      retryAt: 0,
      halt: null,
      overhead: averaged(track, result.tokens),
      samples: track.samples + 1,
      pendingSince: null,
    },
    outcome: 'warm',
    usd,
  }
}

export function afterDemandRefresh(
  track: Track,
  result: RefreshResult,
): Refreshed {
  const refreshed = afterRefresh(track, result)
  if (refreshed.outcome !== 'retry' && refreshed.outcome !== 'error') {
    return refreshed
  }
  return {
    ...refreshed,
    outcome: track.halt === 'error' ? 'error' : 'retry',
    track: {
      ...refreshed.track,
      failures: track.failures,
      halt: track.halt,
      retryAt: track.retryAt,
    },
  }
}

export function orphaned(
  track: Track,
  result: RefreshResult,
): GapRecord | null {
  const rates = ratesOf(track)
  const tokens = promptTokensOf(result.tokens) + result.tokens.output
  if (tokens === 0 || rates === undefined) {
    return null
  }
  return {
    ...NO_GAP,
    startedAt: result.startedAt,
    at: result.endedAt,
    outcome: 'none',
    refreshes: 1,
    spentUsd: costOf(rates, result.tokens),
    refreshTokens: tokens,
    ledgerUsd: result.ledgerUsd,
  }
}

export function afterLostRefresh(track: Track, now: number): Track {
  if (track.pendingSince === null) {
    return track
  }
  const usd = refreshUsd(track)
  return {
    ...track,
    lastWarmAt: Math.max(track.lastWarmAt, track.pendingSince),
    open: {
      ...track.open,
      at: now,
      refreshes: track.open.refreshes + 1,
      spentUsd: track.open.spentUsd + usd,
      refreshTokens: track.open.refreshTokens + track.forkPrefixTokens,
    },
    pendingSince: null,
  }
}
