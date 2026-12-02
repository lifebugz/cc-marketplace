import type { HaltReason, Ttl } from '../types'

import { TTL_MS } from './money'

export interface Settings {
  readonly isEnabled: boolean
  readonly leadMinutes: number
  readonly windowHours: number
  readonly waitsForIdleCompaction: boolean
}

export type StopReason = HaltReason | 'window' | 'cap' | 'small' | 'expired'

export interface Gap {
  readonly ttl: Ttl
  readonly lastRequestAt: number
  readonly lastWarmAt: number
  readonly refreshes: number
  readonly cap: number
  readonly coldExtraUsd: number
  readonly retryAt: number
  readonly halt?: HaltReason
}

export type Verdict =
  | { readonly kind: 'off' }
  | { readonly kind: 'refresh' }
  | { readonly kind: 'wait'; readonly at: number }
  | { readonly kind: 'stop'; readonly reason: StopReason }

export interface Replay {
  readonly refreshes: number
  readonly isWarmAtReturn: boolean
}

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const LATE_MARGIN_MS = 30 * 1000
const MAX_LEAD_MINUTES: Readonly<Record<Ttl, number>> = { '5m': 1, '1h': 30 }
const IDLE_COMPACTION_SHARE = 0.9
export const MIN_COLD_EXTRA_USD = 0.01

export function expiresAt(gap: Gap): number {
  return gap.lastWarmAt + TTL_MS[gap.ttl]
}

export function windowEndsAt(gap: Gap, settings: Settings): number {
  return gap.lastRequestAt + settings.windowHours * HOUR_MS
}

function dueAt(gap: Gap, settings: Settings): number {
  const lead =
    Math.min(settings.leadMinutes, MAX_LEAD_MINUTES[gap.ttl]) * MINUTE_MS
  const beforeExpiry = expiresAt(gap) - lead
  const isHeldForCompaction =
    settings.waitsForIdleCompaction && gap.ttl === '1h' && gap.refreshes === 0
  const afterCompaction =
    gap.lastWarmAt + IDLE_COMPACTION_SHARE * TTL_MS['1h'] + LATE_MARGIN_MS
  return Math.max(
    beforeExpiry,
    gap.retryAt,
    isHeldForCompaction ? afterCompaction : 0,
  )
}

export function lateAt(gap: Gap): number {
  return expiresAt(gap) - LATE_MARGIN_MS
}

function standingStop(gap: Gap, settings: Settings): StopReason | undefined {
  if (gap.halt !== undefined) {
    return gap.halt
  }
  if (expiresAt(gap) >= windowEndsAt(gap, settings)) {
    return 'window'
  }
  if (gap.coldExtraUsd < MIN_COLD_EXTRA_USD) {
    return 'small'
  }
  return gap.refreshes >= gap.cap ? 'cap' : undefined
}

export function judge(gap: Gap, settings: Settings, now: number): Verdict {
  if (now >= expiresAt(gap)) {
    return { kind: 'stop', reason: gap.halt ?? 'expired' }
  }
  if (!settings.isEnabled) {
    return { kind: 'off' }
  }
  const reason = standingStop(gap, settings)
  if (reason !== undefined) {
    return { kind: 'stop', reason }
  }
  const at = dueAt(gap, settings)
  if (now < at) {
    return { kind: 'wait', at }
  }
  return now < lateAt(gap)
    ? { kind: 'refresh' }
    : { kind: 'stop', reason: 'expired' }
}

export function schedule(gap: Gap, settings: Settings): number[] {
  const times: number[] = []
  let next = gap
  while (settings.isEnabled && standingStop(next, settings) === undefined) {
    const at = dueAt(next, settings)
    times.push(at)
    next = {
      ...next,
      lastWarmAt: at,
      refreshes: next.refreshes + 1,
      retryAt: 0,
    }
  }
  return times
}

export function replay(
  gap: Gap,
  settings: Settings,
  returnedAt: number,
): Replay {
  const made = schedule(gap, { ...settings, isEnabled: true }).filter(
    at => at < returnedAt,
  )
  const lastWarmAt = made.at(-1) ?? gap.lastWarmAt
  return {
    refreshes: made.length,
    isWarmAtReturn: returnedAt < lastWarmAt + TTL_MS[gap.ttl],
  }
}
