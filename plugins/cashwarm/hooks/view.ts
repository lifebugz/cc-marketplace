import type { PromptCacheMissCause } from 'claude-code'

import type { Period, Track, Ttl } from '../types'

import { TTL_MS } from './money'
import type { Settings, StopReason, Verdict } from './plan'
import { expiresAt, judge, schedule, windowEndsAt } from './plan'
import type { DayNet, Totals } from './stats'
import { netOf } from './stats'
import { coldUsd, gapOf, refreshUsd } from './track'

export interface Moment {
  readonly now: number
  readonly utcOffsetMinutes: number
}

export type Heat = 'waiting' | 'unknown' | 'warm' | 'cold'

export interface Glance {
  readonly heat: Heat
  readonly isRefreshing: boolean
  readonly minutesLeft: number
  readonly shareLeft: number
  readonly expiresAt: number
  readonly nextRefreshAt: number | null
  readonly stop: StopReason | 'off' | null
  readonly prefixTokens: number
  readonly coldUsd: number
  readonly weekNetUsd: number
}

const MINUTE_MS = 60 * 1000
const MINUS = '−'
const CAUSE_WORDS: Readonly<Record<PromptCacheMissCause, string>> = {
  system_prompt_changed: 'the system prompt changed',
  tools_changed: 'the tools changed',
  model_changed: 'the model changed',
  fast_mode_changed: 'fast mode was switched',
  cache_scope_or_ttl_changed: 'the cache scope or lifetime changed',
  betas_changed: 'the API beta features changed',
  effort_changed: 'the effort level changed',
  thinking_mode_changed: 'the thinking mode changed',
  thinking_display_changed: 'the thinking display changed',
  auto_mode_changed: 'auto mode was switched',
  overage_changed: 'usage moved into or out of overage',
  extra_body_changed: 'extra request fields changed',
  defer_loading_changed: 'the tools loaded on demand changed',
  messages_rewritten: 'the conversation was rewritten',
  ttl_expired_5m: 'the 5 minute cache expired',
  ttl_expired_1h: 'the 1 hour cache expired',
  likely_server_side: 'the server probably dropped it',
  unknown: 'the cause is unknown',
}

function isMissCause(cause: string): cause is PromptCacheMissCause {
  return Object.hasOwn(CAUSE_WORDS, cause)
}

export function causeWords(causes: readonly string[]): string {
  return causes
    .map(cause =>
      isMissCause(cause) ? CAUSE_WORDS[cause] : cause.replaceAll('_', ' '),
    )
    .join(' and ')
}

export function clock(atMs: number, utcOffsetMinutes: number): string {
  return new Date(atMs + utcOffsetMinutes * MINUTE_MS)
    .toISOString()
    .slice(11, 16)
}

export function usd(amount: number): string {
  return `$${Math.abs(amount).toFixed(2)}`
}

export function signedUsd(amount: number): string {
  const cents = Math.round(amount * 100)
  return `${cents < 0 ? MINUS : '+'}${usd(cents / 100)}`
}

export function compactTokens(tokens: number): string {
  return tokens < 1000
    ? String(Math.round(tokens))
    : `${String(Math.round(tokens / 1000))}k`
}

function stopOf(verdict: Verdict): StopReason | 'off' | null {
  if (verdict.kind === 'stop') {
    return verdict.reason
  }
  return verdict.kind === 'off' ? 'off' : null
}

export function glanceOf(
  track: Track | null,
  settings: Settings,
  now: number,
  weekNetUsd: number,
  isRefreshing: boolean,
): Glance {
  const blank: Glance = {
    heat: 'waiting',
    isRefreshing: false,
    minutesLeft: 0,
    shareLeft: 0,
    expiresAt: 0,
    nextRefreshAt: null,
    stop: null,
    prefixTokens: 0,
    coldUsd: 0,
    weekNetUsd,
  }
  if (track === null) {
    return blank
  }
  const gap = gapOf(track)
  if (gap === undefined) {
    return { ...blank, heat: 'unknown', prefixTokens: track.prefixTokens }
  }
  const verdict = judge(gap, settings, now)
  const expires = expiresAt(gap)
  const left = Math.max(0, expires - now)
  return {
    heat: left > 0 ? 'warm' : 'cold',
    isRefreshing,
    minutesLeft: Math.ceil(left / MINUTE_MS),
    shareLeft: left / TTL_MS[gap.ttl],
    expiresAt: expires,
    nextRefreshAt: verdict.kind === 'wait' ? verdict.at : null,
    stop: stopOf(verdict),
    prefixTokens: track.prefixTokens,
    coldUsd: coldUsd(track),
    weekNetUsd,
  }
}

export function stopText(
  stop: StopReason | 'off',
  settings: Settings,
  model: string,
): string {
  const texts: Readonly<Record<StopReason | 'off', string>> = {
    off: 'refresh off',
    window: `${String(settings.windowHours)}h reached, no more refreshes`,
    cap: 'refresh cap reached, no more refreshes',
    small: 'too small to be worth a refresh',
    expired: 'expired before a refresh could be sent',
    miss: 'a refresh found the cache gone, stopped',
    error: 'the refresh failed, stopped',
    unavailable: 'refresh not available here',
    'no-price': `no list price for ${model}, refresh paused`,
    unfinished: 'refresh starts after a finished turn',
  }
  return texts[stop]
}

function warmParts(
  glance: Glance,
  settings: Settings,
  model: string,
  offset: number,
): string[] {
  const head = [
    `● warm ${String(glance.minutesLeft)}m`,
    `expires ${clock(glance.expiresAt, offset)}`,
  ]
  if (glance.stop === 'off') {
    return [...head, 'refresh off', `cold costs ≈ ${usd(glance.coldUsd)}`]
  }
  if (glance.stop !== null) {
    return [...head, stopText(glance.stop, settings, model)]
  }
  return glance.nextRefreshAt === null
    ? [...head, 'refresh due']
    : [...head, `next refresh ${clock(glance.nextRefreshAt, offset)}`]
}

function stateParts(
  glance: Glance,
  settings: Settings,
  model: string,
  offset: number,
): string[] {
  if (glance.heat === 'waiting') {
    return ['◌ waiting for the first reply']
  }
  if (glance.heat === 'unknown') {
    return glance.prefixTokens === 0
      ? ['○ nothing cached']
      : ['◌ cache lifetime not known yet']
  }
  if (glance.isRefreshing) {
    return [
      '◌ refreshing…',
      `cache was due to expire ${clock(glance.expiresAt, offset)}`,
    ]
  }
  if (glance.heat === 'warm') {
    return warmParts(glance, settings, model, offset)
  }
  const isBroken =
    glance.stop === 'error' ||
    glance.stop === 'miss' ||
    glance.stop === 'unavailable'
  return [
    `○ cold since ${clock(glance.expiresAt, offset)}`,
    ...(isBroken ? [stopText(glance.stop, settings, model)] : []),
    `next message re-writes ${compactTokens(glance.prefixTokens)} ≈ ${usd(glance.coldUsd)}`,
  ]
}

export function statusText(
  glance: Glance,
  settings: Settings,
  model: string,
  moment: Moment,
): string {
  const state = stateParts(glance, settings, model, moment.utcOffsetMinutes)
  const net = `${signedUsd(glance.weekNetUsd)} (7d)`
  const parts =
    Math.round(glance.weekNetUsd * 100) < 0
      ? [`LOSING ${net}`, ...state]
      : [...state, `net ${net}`]
  return parts.join(' · ')
}

export interface Board {
  readonly glance: Glance
  readonly moment: Moment
  readonly settings: Settings
  readonly model: string
  readonly ttl: Ttl | null
  readonly planned: readonly number[]
  readonly warmUntil: number | null
  readonly isCapped: boolean
  readonly refreshUsd: number
  readonly period: Period
  readonly shown: Totals
  readonly week: Totals
  readonly all: Totals
  readonly daily: readonly DayNet[]
  readonly pricesAsOf: string
  readonly isResetArmed: boolean
  readonly coldCauses: readonly string[] | null
}

export interface Share {
  readonly label: string
  readonly hint: string
  readonly usd: number
  readonly share: number
}

export const PERIOD_NAMES: Readonly<Record<Period, string>> = {
  session: 'Session',
  week: '7 days',
  all: 'All time',
}

export interface Plan {
  readonly planned: readonly number[]
  readonly warmUntil: number | null
  readonly isCapped: boolean
}

export function planOf(track: Track | null, settings: Settings): Plan {
  const gap = track === null ? undefined : gapOf(track)
  if (gap === undefined) {
    return { planned: [], warmUntil: null, isCapped: false }
  }
  const planned = schedule(gap, settings)
  const warmUntil = (planned.at(-1) ?? gap.lastWarmAt) + TTL_MS[gap.ttl]
  return {
    planned,
    warmUntil,
    isCapped: warmUntil < windowEndsAt(gap, settings),
  }
}

export function refreshUsdOf(track: Track | null): number {
  return track === null ? 0 : refreshUsd(track)
}

export function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`
}

export function isLosing(totals: Totals): boolean {
  return Math.round(netOf(totals) * 100) < 0
}

export function sharesOf(totals: Totals): Share[] {
  const whole = Math.max(totals.spentUsd, Number.EPSILON)
  const rows = [
    ['Paid off', 'you came back to a warm cache', totals.paidUsd],
    ['Never came back', 'session left or closed', totals.noReturnUsd],
    ['Not needed', 'you came back before it expired', totals.earlyUsd],
    ['Miss', 'the cache was already gone', totals.missUsd],
  ] as const
  return rows.map(([label, hint, amount]) => ({
    label,
    hint,
    usd: amount,
    share: amount / whole,
  }))
}

export function lossReason(totals: Totals): string {
  const worst = Math.max(totals.noReturnUsd, totals.earlyUsd, totals.missUsd)
  if (worst === totals.noReturnUsd) {
    return `${usd(worst)} went on ${counted(totals.noReturnRefreshes, 'refresh', 'refreshes')} for sessions you never came back to.`
  }
  return worst === totals.earlyUsd
    ? `${usd(worst)} went on refreshes you did not need: you came back before the cache expired.`
    : `${usd(worst)} went on refreshes that found the cache already gone.`
}

export function ledgerNote(totals: Totals): string | null {
  const apart = Math.abs(totals.spentUsd - totals.ledgerUsd)
  return totals.ledgerUsd > 0 && apart > 0.05 * totals.ledgerUsd
    ? `cashwarm prices these refreshes at ${usd(totals.spentUsd)} from their token counts; Claude Code's own cost ledger says ${usd(totals.ledgerUsd)}.`
    : null
}

export function modelName(model: string): string {
  const named =
    /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model)
  const family = named?.[1]
  const major = named?.[2]
  if (family === undefined || major === undefined) {
    return model
  }
  const minor = named?.[3]
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor === undefined ? '' : `.${minor}`}`
}
