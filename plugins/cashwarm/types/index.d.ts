export type Ttl = '5m' | '1h'

export type HaltReason =
  'miss' | 'error' | 'unavailable' | 'no-price' | 'unfinished'

export type Outcome = 'open' | 'paid' | 'early' | 'cold' | 'none' | 'off'

export interface RefreshOverhead {
  readonly input: number
  readonly output: number
}

export interface GapRecord {
  readonly startedAt: number
  readonly at: number
  readonly outcome: Outcome
  readonly refreshes: number
  readonly misses: number
  readonly spentUsd: number
  readonly missUsd: number
  readonly savedUsd: number
  readonly savedTokens: number
  readonly refreshTokens: number
  readonly ledgerUsd: number
  readonly offExtraUsd: number
  readonly offRefreshes: number
  readonly offCostUsd: number
  readonly offNetUsd: number
  readonly causes?: readonly string[]
}

export interface Track {
  readonly model: string
  readonly ttl: Ttl | null
  readonly prefixTokens: number
  readonly forkPrefixTokens: number
  readonly lastRequestAt: number
  readonly lastWarmAt: number
  readonly failures: number
  readonly retryAt: number
  readonly halt: HaltReason | null
  readonly overhead: RefreshOverhead
  readonly samples: number
  readonly open: GapRecord
  readonly pendingSince: number | null
  readonly isPrefixStale: boolean
  readonly requests?: number
}

export type Period = 'session' | 'week' | 'all'

export interface Look {
  readonly period: Period
  readonly isPaneOpen: boolean
  readonly isResetArmed: boolean
}

declare module 'claude-code' {
  interface PluginState {
    cashwarm: {
      track: Shaped<Track | null>
      look: Shaped<Look>
    }
  }
}
