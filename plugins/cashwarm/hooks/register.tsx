import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ModelUsage,
  PluginOptions,
  Register,
  TurnUsage,
} from 'claude-code'

import type { GapRecord, Look, Period, Track, Ttl } from '../types'

import type { BandActions } from './band'
import { bandRow } from './band'
import type { Answer, Beat, Call, Chat, Ending, Titles } from './calls'
import {
  ANSWER_KEEP_MS,
  ANSWER_KEY_PREFIX,
  BEAT_MS,
  CALL_KEY,
  OPEN_KEY_PREFIX,
  TITLE_ROWS,
  answerKey,
  answerOf,
  answererOf,
  beatOf,
  callOf,
  isBeating,
  dirOf,
  isOpen,
  reportOf,
  resultText,
  summaryOf,
  titleOf,
  titlesIn,
} from './calls'
import type { Tokens } from './money'
import { TTL_MS, hasPrice, pricesAsOf, usePrices } from './money'
import { PRICE_PAGE, keptPricesOf, priceTableOn } from './page'
import type { KeptPrices, PriceTable } from './page'
import type { PaneActions } from './pane'
import { richPane, terminalPane } from './pane'
import type { Settings } from './plan'
import { expiresAt, judge } from './plan'
import type { SessionStats, Totals } from './stats'
import {
  ARCHIVE_KEY,
  NO_GAP,
  NO_TOTALS,
  SESSION_KEY_PREFIX,
  addTotals,
  dailyNet,
  isExpired,
  lastColdCauses,
  netOf,
  sessionStatsOf,
  since,
  totalsFrom,
  totalsOf,
} from './stats'
import type { ForkReply, RefreshOutcome, RefreshResult } from './track'
import {
  NO_TOKENS,
  abandoned,
  afterLostRefresh,
  afterMain,
  afterDemandRefresh,
  afterRefresh,
  afterRewind,
  afterTurn,
  gapOf,
  orphaned,
  refusalNow,
} from './track'
import type { Board } from './view'
import { clock, glanceOf, planOf, refreshUsdOf, statusText } from './view'

interface Book {
  readonly own: readonly GapRecord[]
  readonly others: readonly GapRecord[]
  readonly archive: Totals
}

interface Kept<T> {
  readonly value: T
  readonly over: T
}

interface Overrides {
  readonly enabled?: Kept<boolean>
  readonly windowHours?: Kept<number>
}

interface Timer {
  readonly cancel: () => void
}

interface CacheFigures {
  readonly expiresAt?: number
  readonly ttl: Ttl
  readonly lastMissCauses?: readonly string[]
}

type AskedBy = 'timer' | 'you' | 'all'

interface Tally {
  readonly answers: readonly Answer[]
  readonly silent: readonly Chat[]
}

interface Done {
  readonly outcome: RefreshOutcome | 'after-reset'
  readonly usd: number
}

const PROMPT =
  '[cashwarm] Automated cache refresh, not from the user. You have no tools in this request, so call none and do not go on with any task. Reply with exactly: ok'
const PANE = 'cashwarm'
const ALL_COMMAND = 'cashwarm-all'
const USAGE = 'usage: /cashwarm · /cashwarm now · /cashwarm all'
const TICK_MS = 5000
const SUMMARY_AFTER_MS = 12 * 1000
const HEADLESS_WAIT_MS = 9 * 1000
const TITLE_READ_MS = 5 * 1000
const RESULT_SHOWN_MS = 10 * 1000
const STATE_OF: Readonly<Record<Done['outcome'], Ending['state']>> = {
  warm: 'refreshed',
  miss: 'missed',
  retry: 'failed',
  error: 'failed',
  unavailable: 'unavailable',
  overtaken: 'refreshed',
  'after-reset': 'reset',
}
const SLEEP_GAP_MS = 30 * 1000
const AWAKE_BEFORE_REFRESH_MS = 60 * 1000
const OVERRIDES_KEY = 'overrides'
const PRICES_KEY = 'prices'
const PRICES_READ_MS = 60 * 1000
const PRICE_PAGE_ASK_MS = 60 * 60 * 1000
const STORE_TRIES = 5
const CONTENDED = 'other sessions kept changing it'
const NO_MENU = 'no /config row'
const RELOADED = 'was unloaded'
const DAYS_SHOWN = 7
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on'])

const track = atom({ plugin: 'cashwarm', key: 'track' } as const, null, {
  shape: 'track-2',
})

const look = atom(
  { plugin: 'cashwarm', key: 'look' } as const,
  { period: 'week', isPaneOpen: false, isResetArmed: false },
  { shape: 'look-1' },
)

let settings: Settings = {
  isEnabled: true,
  leadMinutes: 5,
  windowHours: 12,
  waitsForIdleCompaction: false,
}
let base: Settings = settings
let overrides: Overrides = {}
let forkTtl: Ttl = '5m'
let ticker: Timer | undefined
let mainRequests = 0
let isRefreshing = false
let servedCallId: string | undefined
let lastBeatAt: number | undefined
let hasEnded = false
let titles: Titles = {}
let dir = ''
let isChatStale = true
let isFindingPrice = false
let pricesReadAt: number | undefined
let toldPriceProblem = ''
let lastTickAt: number | undefined
let awakeSince = 0
let shownStatus: string | undefined
let book: Book = { own: [], others: [], archive: NO_TOTALS }
let logPath: string | undefined
const logLines: string[] = []

function settingsOf(options: PluginOptions): Settings {
  const lead = options['leadMinutes']
  const hours = options['windowHours']
  return {
    isEnabled: options['enabled'] !== false,
    leadMinutes: typeof lead === 'number' ? lead : 5,
    windowHours: typeof hours === 'number' ? hours : 12,
    waitsForIdleCompaction: false,
  }
}

function keptOf<T>(
  stored: unknown,
  isValue: (value: unknown) => value is T,
): Kept<T> | undefined {
  if (typeof stored !== 'object' || stored === null) {
    return undefined
  }
  const value: unknown = Reflect.get(stored, 'value')
  const over: unknown = Reflect.get(stored, 'over')
  return isValue(value) && isValue(over) ? { value, over } : undefined
}

function isFlag(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

function isAmount(value: unknown): value is number {
  return typeof value === 'number'
}

function overridesOf(stored: unknown): Overrides {
  if (typeof stored !== 'object' || stored === null) {
    return {}
  }
  const enabled = keptOf(Reflect.get(stored, 'enabled'), isFlag)
  const hours = keptOf(Reflect.get(stored, 'windowHours'), isAmount)
  return {
    ...(enabled?.over === base.isEnabled ? { enabled } : {}),
    ...(hours?.over === base.windowHours ? { windowHours: hours } : {}),
  }
}

function applyOverrides(): void {
  settings = {
    ...base,
    isEnabled: overrides.enabled?.value ?? base.isEnabled,
    windowHours: overrides.windowHours?.value ?? base.windowHours,
    waitsForIdleCompaction: settings.waitsForIdleCompaction,
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function changeOverrides(
  $: EngineInterface,
  change: (stored: Overrides) => Overrides,
): Promise<void> {
  for (let tries = 0; tries < STORE_TRIES; tries += 1) {
    const held = await $.store.get(OVERRIDES_KEY, { isVersioned: true })
    const next = change(overridesOf(held.value))
    const isKept =
      JSON.stringify(held.value ?? {}) === JSON.stringify(next) ||
      (await $.store.set(OVERRIDES_KEY, next, { ifVersion: held.version }))
        .isSet
    if (isKept) {
      overrides = next
      applyOverrides()
      return
    }
  }
  throw new Error(CONTENDED)
}

async function saveOverrides(
  $: EngineInterface,
  change: (stored: Overrides) => Overrides,
): Promise<boolean> {
  try {
    await changeOverrides($, change)
    return true
  } catch (error) {
    $.ui.toast(`That setting could not be saved: ${reasonOf(error)}`)
    return false
  }
}

function without(field: 'enabled' | 'windowHours', from: Overrides): Overrides {
  return field === 'enabled'
    ? overridesOf({ windowHours: from.windowHours })
    : overridesOf({ enabled: from.enabled })
}

function isTtl(value: unknown): value is Ttl {
  return value === '5m' || value === '1h'
}

function isOn(value: string | undefined): boolean {
  return value !== undefined && TRUE_WORDS.has(value.toLowerCase())
}

async function readForkTtl($: EngineInterface): Promise<Ttl> {
  if (isOn(await $.env.get('FORCE_PROMPT_CACHING_5M'))) {
    return '5m'
  }
  const fromEnv = await $.env.get('CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL')
  if (isTtl(fromEnv)) {
    return fromEnv
  }
  const fromSettings = await $.settings.read({ key: 'subagentPromptCacheTtl' })
  if (isTtl(fromSettings)) {
    return fromSettings
  }
  return isOn(await $.env.get('ENABLE_PROMPT_CACHING_1H')) ? '1h' : '5m'
}

function tokensOfTurn(usage: Readonly<TurnUsage>, known: Ttl | null): Tokens {
  const fiveMinute = usage.ephemeral_5m_input_tokens
  const oneHour = usage.ephemeral_1h_input_tokens
  const unsplit =
    usage.cache_creation_input_tokens - (fiveMinute ?? 0) - (oneHour ?? 0)
  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    read: usage.cache_read_input_tokens,
    write5m: (fiveMinute ?? 0) + (known === '1h' ? 0 : unsplit),
    write1h: (oneHour ?? 0) + (known === '1h' ? unsplit : 0),
  }
}

function ttlOfTurn(usage: Readonly<TurnUsage>): Ttl | null {
  if ((usage.ephemeral_1h_input_tokens ?? 0) > 0) {
    return '1h'
  }
  return (usage.ephemeral_5m_input_tokens ?? 0) > 0 ? '5m' : null
}

function tokensOfFork(usage: Readonly<ModelUsage>): Tokens {
  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    read: usage.cache_read_input_tokens,
    write5m: forkTtl === '5m' ? usage.cache_creation_input_tokens : 0,
    write1h: forkTtl === '1h' ? usage.cache_creation_input_tokens : 0,
  }
}

function weekNet(now: number): number {
  return netOf(totalsOf(since([...book.own, ...book.others], now - WEEK_MS)))
}

function gapsFor(period: Period, now: number): readonly GapRecord[] {
  if (period === 'session') {
    return book.own
  }
  const everyGap = [...book.own, ...book.others]
  return period === 'week' ? since(everyGap, now - WEEK_MS) : everyGap
}

function totalsFor(period: Period, now: number): Totals {
  const totals = totalsOf(gapsFor(period, now))
  return period === 'all' ? addTotals(book.archive, totals) : totals
}

async function boardOf($: EngineInterface): Promise<Board> {
  const now = await $.clock.now()
  const current = await read($, track)
  const shown = await read($, look)
  const utcOffsetMinutes = -new Date(now).getTimezoneOffset()
  const plan = planOf(current, settings)
  return {
    glance: glanceOf(current, settings, now, weekNet(now), isRefreshing),
    moment: { now, utcOffsetMinutes },
    settings,
    model: current?.model ?? '',
    ttl: current?.ttl ?? null,
    planned: plan.planned,
    warmUntil: plan.warmUntil,
    isCapped: plan.isCapped,
    refreshUsd: refreshUsdOf(current),
    period: shown.period,
    shown: totalsFor(shown.period, now),
    week: totalsFor('week', now),
    all: totalsFor('all', now),
    daily: dailyNet(
      [...book.own, ...book.others],
      now,
      utcOffsetMinutes,
      DAYS_SHOWN,
    ),
    pricesAsOf: pricesAsOf(current?.model ?? ''),
    isResetArmed: shown.isResetArmed,
    coldCauses: lastColdCauses(gapsFor(shown.period, now)),
  }
}

async function setLook(
  $: EngineInterface,
  change: Partial<Look>,
): Promise<void> {
  await update($, look, current => ({ ...current, ...change }))
}

async function openPane($: EngineInterface): Promise<void> {
  await loadBook($)
  await setLook($, { isPaneOpen: true, isResetArmed: false })
  await $.ui.open({ id: PANE, title: 'cashwarm' })
}

async function closePane($: EngineInterface): Promise<void> {
  await setLook($, { isPaneOpen: false, isResetArmed: false })
  await $.ui.close({ id: PANE })
}

async function refusalOf(
  $: EngineInterface,
  key: string,
  value: boolean | number,
): Promise<string | undefined> {
  try {
    const answer = await $.config.set({ key, value })
    return 'deny' in answer ? answer.deny : undefined
  } catch (error) {
    return String(error)
  }
}

async function setOption(
  $: EngineInterface,
  field: 'enabled' | 'windowHours',
  value: boolean | number,
): Promise<void> {
  await setLook($, { isResetArmed: false })
  if (!(await saveOverrides($, stored => without(field, stored)))) {
    return
  }
  const refusal = await refusalOf($, `cashwarm.${field}`, value)
  if (refusal === undefined || refusal.includes(RELOADED)) {
    return
  }
  if (!refusal.includes(NO_MENU)) {
    $.ui.toast(`That setting could not be changed: ${refusal}`)
    return
  }
  const kept = {
    value,
    over: field === 'enabled' ? base.isEnabled : base.windowHours,
  }
  const isKept = await saveOverrides($, stored =>
    overridesOf({ ...stored, [field]: kept }),
  )
  if (!isKept) {
    return
  }
  shownStatus = undefined
  await draw($)
}

async function resetStats($: EngineInterface): Promise<void> {
  const shown = await read($, look)
  if (!shown.isResetArmed) {
    await setLook($, { isResetArmed: true })
    return
  }
  const keys = await $.store.keys()
  for (const key of keys) {
    if (key === ARCHIVE_KEY || key.startsWith(SESSION_KEY_PREFIX)) {
      await $.store.delete(key)
    }
  }
  book = { own: [], others: [], archive: NO_TOTALS }
  await update($, track, current =>
    current === null
      ? null
      : {
          ...current,
          open: {
            ...NO_GAP,
            startedAt: current.lastRequestAt,
            at: current.lastRequestAt,
          },
        },
  )
  await note($, { event: 'reset' })
  await setLook($, { isResetArmed: false })
  shownStatus = undefined
  await draw($)
}

function paneActions($: EngineInterface): PaneActions {
  return {
    warmNow: (): void => {
      startNow($)
    },
    warmAll: async () => warmAll($),
    toggle: async () => setOption($, 'enabled', !settings.isEnabled),
    setWindow: async hours => setOption($, 'windowHours', hours),
    setPeriod: async period => setLook($, { period, isResetArmed: false }),
    reset: async () => resetStats($),
    close: async () => closePane($),
  }
}

function bandActions($: EngineInterface): BandActions {
  return {
    open: async () => openPane($),
    toggle: async () => setOption($, 'enabled', !settings.isEnabled),
  }
}

async function draw($: EngineInterface): Promise<void> {
  await drawAt($, await $.clock.now(), await read($, track))
}

async function drawAt(
  $: EngineInterface,
  now: number,
  current: Track | null,
): Promise<void> {
  const glance = glanceOf(current, settings, now, weekNet(now), isRefreshing)
  const text = statusText(glance, settings, current?.model ?? '', {
    now,
    utcOffsetMinutes: -new Date(now).getTimezoneOffset(),
  })
  if (text === shownStatus) {
    return
  }
  shownStatus = text
  const surfaces = await $.session.surfaces()
  $.ui.status(surfaces.includes('terminal') ? text : undefined)
  $.ui.invalidate('ui.render')
}

async function note(
  $: EngineInterface,
  event: Readonly<Record<string, unknown>>,
): Promise<void> {
  const at = await $.clock.now()
  if (logPath === undefined) {
    const env = await $.process.hookEnv()
    const folder = env['CLAUDE_PLUGIN_DATA']
    if (folder === undefined) {
      return
    }
    logPath = `${folder}/log/${await $.session.id()}.${String(at)}.jsonl`
  }
  logLines.push(JSON.stringify({ at, ...event }))
  await $.fs.write(logPath, `${logLines.join('\n')}\n`)
}

async function saveGap($: EngineInterface, gap: GapRecord): Promise<void> {
  const key = `${SESSION_KEY_PREFIX}${await $.session.id()}`
  const stored = sessionStatsOf(await $.store.get(key))
  const kept = (stored?.gaps ?? []).filter(
    one => one.startedAt !== gap.startedAt,
  )
  const stats: SessionStats = {
    version: 1,
    updatedAt: gap.at,
    gaps: [...kept, gap],
  }
  await $.store.set(key, stats)
  book = { ...book, own: stats.gaps }
}

async function foldIntoArchive(
  $: EngineInterface,
  key: string,
  now: number,
): Promise<void> {
  const held = await $.store.get(key, { isVersioned: true })
  const stats = sessionStatsOf(held.value)
  if (stats === undefined || !isExpired(stats, now)) {
    return
  }
  const claim = await $.store.delete(key, { ifVersion: held.version })
  if (!claim.isDeleted) {
    return
  }
  try {
    await addToArchive($, stats.gaps)
  } catch (error) {
    await $.store.set(key, stats)
    throw new Error(`${key} stays apart from the archive: ${reasonOf(error)}`, {
      cause: error,
    })
  }
}

async function addToArchive(
  $: EngineInterface,
  gaps: readonly GapRecord[],
): Promise<void> {
  for (let tries = 0; tries < STORE_TRIES; tries += 1) {
    const stored = await $.store.get(ARCHIVE_KEY, { isVersioned: true })
    const archive = addTotals(
      totalsFrom(stored.value) ?? NO_TOTALS,
      totalsOf(gaps),
    )
    const written = await $.store.set(ARCHIVE_KEY, archive, {
      ifVersion: stored.version,
    })
    if (written.isSet) {
      return
    }
  }
  throw new Error(CONTENDED)
}

async function loadBook($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const ownKey = `${SESSION_KEY_PREFIX}${await $.session.id()}`
  const keys = await $.store.keys()
  let own: readonly GapRecord[] = []
  const others: GapRecord[] = []
  for (const key of keys.filter(one => one.startsWith(SESSION_KEY_PREFIX))) {
    const stats = sessionStatsOf(await $.store.get(key))
    if (stats === undefined) {
      continue
    }
    if (key === ownKey) {
      own = stats.gaps
    } else if (isExpired(stats, now)) {
      await foldIntoArchive($, key, now).catch((error: unknown) => {
        $.ui.log(String(error), { to: 'debug' })
      })
    } else {
      others.push(...stats.gaps)
    }
  }
  const archive = totalsFrom(await $.store.get(ARCHIVE_KEY)) ?? NO_TOTALS
  book = { own, others, archive }
}

function missCausesOf(
  cache: CacheFigures | undefined,
  stepAt: number,
): readonly string[] | null {
  const isThisRequest =
    cache?.expiresAt !== undefined &&
    cache.expiresAt >= stepAt + TTL_MS[cache.ttl]
  const causes = isThisRequest ? cache.lastMissCauses : undefined
  return causes === undefined || causes.length === 0 ? null : causes
}

async function settle(
  $: EngineInterface,
  at: number,
  model: string,
  usage: Readonly<TurnUsage>,
): Promise<void> {
  const previous = await read($, track)
  const ttl = ttlOfTurn(usage)
  const cache = (await $.session.usage()).promptCache
  const settled = afterMain(
    previous ?? undefined,
    {
      at,
      model: usage.model === '' ? model : usage.model,
      tokens: tokensOfTurn(usage, ttl ?? previous?.ttl ?? null),
      ttl,
      causes: missCausesOf(cache, at),
    },
    settings,
  )
  await update($, track, () => settled.track)
  if (settled.closed !== null) {
    await saveGap($, settled.closed)
    await note($, { event: 'return', ...settled.closed })
  }
  await draw($)
}

async function endGap($: EngineInterface, why: string): Promise<void> {
  const current = await read($, track)
  if (current === null) {
    return
  }
  const left = abandoned(current)
  await update($, track, () => null)
  if (left !== null) {
    await saveGap($, left)
    await note($, { event: 'end', why, ...left })
  }
  await draw($)
}

async function askFork(
  $: EngineInterface,
): Promise<{ readonly reply: ForkReply; readonly tokens: Tokens }> {
  try {
    const result = await $.model.fork({ prompt: PROMPT })
    if (result.isAnswered || result.reason === 'empty-reply') {
      return { reply: 'answered', tokens: tokensOfFork(result.usage) }
    }
    if (result.reason === 'nothing-to-fork') {
      return { reply: 'nothing-to-fork', tokens: NO_TOKENS }
    }
    return { reply: result.reason, tokens: tokensOfFork(result.usage) }
  } catch (error) {
    $.ui.log(`refresh could not be sent: ${String(error)}`, { to: 'debug' })
    return { reply: 'threw', tokens: NO_TOKENS }
  }
}

async function sendRefresh($: EngineInterface, by: AskedBy): Promise<Done> {
  const startedAt = await $.clock.now()
  const sentFor = await update($, track, current =>
    current === null ? null : { ...current, pendingSince: startedAt },
  )
  await draw($)
  const before = (await $.session.usage()).cost?.usd
  const asked = await askFork($)
  const after = (await $.session.usage()).cost?.usd
  const result: RefreshResult = {
    startedAt,
    endedAt: await $.clock.now(),
    reply: asked.reply,
    tokens: asked.tokens,
    ledgerUsd: before === undefined || after === undefined ? 0 : after - before,
  }
  let outcome: RefreshOutcome | undefined
  let usd = 0
  const next = await update($, track, current => {
    if (current === null) {
      return null
    }
    const refreshed =
      by === 'timer'
        ? afterRefresh(current, result)
        : afterDemandRefresh(current, result)
    outcome = refreshed.outcome
    usd = refreshed.usd
    return refreshed.track
  })
  const left =
    next === null && sentFor !== null ? orphaned(sentFor, result) : null
  if (next !== null && next.open.refreshes > 0) {
    await saveGap($, next.open)
  } else if (left !== null) {
    await saveGap($, left)
  }
  const done: Done = {
    outcome: outcome ?? 'after-reset',
    usd: left?.spentUsd ?? usd,
  }
  await note($, { event: 'refresh', by, ...done, startedAt, ...asked })
  return done
}

async function refresh($: EngineInterface, by: AskedBy): Promise<Done> {
  isRefreshing = true
  const done = await sendRefresh($, by).finally(() => {
    isRefreshing = false
  })
  await draw($)
  return done
}

async function warmOnDemand(
  $: EngineInterface,
  by: 'you' | 'all',
): Promise<Ending> {
  const now = await $.clock.now()
  const current = await read($, track)
  const refusal = refusalNow(current, now, mainRequests > 0 || isRefreshing)
  if (refusal !== null) {
    return { state: refusal, usd: 0 }
  }
  const done = await refresh($, by)
  return { state: STATE_OF[done.outcome], usd: done.usd }
}

function say($: EngineInterface, text: string): void {
  $.ui.toast(text, { place: 'bar', key: PANE, timeoutMs: RESULT_SHOWN_MS })
}

async function warmUntil($: EngineInterface): Promise<string> {
  const current = await read($, track)
  const gap = current === null ? undefined : gapOf(current)
  return gap === undefined
    ? ''
    : clock(expiresAt(gap), -new Date(expiresAt(gap)).getTimezoneOffset())
}

async function warmNow($: EngineInterface): Promise<void> {
  try {
    const result = await warmOnDemand($, 'you')
    say($, resultText(result, await warmUntil($)))
  } catch (error) {
    say($, `the refresh did not finish: ${reasonOf(error)}`)
  }
}

function startNow($: EngineInterface): void {
  $.clock.after(0, () => {
    void warmNow($)
  })
}

async function askAll($: EngineInterface): Promise<Call> {
  const at = await $.clock.now()
  const call: Call = { id: `${await $.session.id()}:${String(at)}`, at }
  await $.store.set(CALL_KEY, call)
  return call
}

async function readTitles($: EngineInterface): Promise<Titles> {
  const { transcriptPath } = await $.session.info()
  if (transcriptPath === '') {
    return {}
  }
  const found = await $.process.run(
    ['grep', '-E', TITLE_ROWS, transcriptPath],
    { timeoutMs: TITLE_READ_MS },
  )
  return titlesIn(found.stdout)
}

async function chatOf($: EngineInterface): Promise<Chat> {
  if (isChatStale) {
    isChatStale = false
    dir = dirOf(await $.session.root(), await $.env.get('HOME'))
    titles = await readTitles($).catch((error: unknown) => {
      $.ui.log(`could not read this chat's title: ${reasonOf(error)}`, {
        to: 'debug',
      })
      return titles
    })
  }
  return { title: titleOf(titles), dir }
}

function retitle(): void {
  isChatStale = true
  lastBeatAt = undefined
  hasEnded = false
}

async function beat($: EngineInterface, now: number): Promise<void> {
  const isDue = lastBeatAt === undefined || now - lastBeatAt >= BEAT_MS
  if (hasEnded || !isDue) {
    return
  }
  lastBeatAt = now
  const open: Beat = { at: now, ...(await chatOf($)) }
  await $.store.set(`${OPEN_KEY_PREFIX}${await $.session.id()}`, open)
}

async function silentChats(
  $: EngineInterface,
  keys: readonly string[],
  answered: ReadonlySet<string>,
  now: number,
): Promise<Chat[]> {
  const silent: Chat[] = []
  for (const key of keys.filter(one => one.startsWith(OPEN_KEY_PREFIX))) {
    const held = await $.store.get(key, { isVersioned: true })
    const open = beatOf(held.value)
    if (open === undefined || !isBeating(open, now)) {
      await $.store.delete(key, { ifVersion: held.version })
    } else if (!answered.has(key.slice(OPEN_KEY_PREFIX.length))) {
      silent.push(open)
    }
  }
  return silent
}

async function gather($: EngineInterface, call: Call): Promise<Tally> {
  const now = await $.clock.now()
  const keys = await $.store.keys()
  const answers: Answer[] = []
  const answered = new Set<string>()
  for (const key of keys.filter(one => one.startsWith(ANSWER_KEY_PREFIX))) {
    const answer = answerOf(await $.store.get(key))
    if (answer?.id === call.id) {
      answers.push(answer)
      answered.add(answererOf(key))
    }
    if (
      answer === undefined ||
      answer.id === call.id ||
      now - answer.at >= ANSWER_KEEP_MS
    ) {
      await $.store.delete(key)
    }
  }
  return { answers, silent: await silentChats($, keys, answered, now) }
}

async function tellAll($: EngineInterface, call: Call): Promise<void> {
  try {
    const tally = await gather($, call)
    say($, summaryOf(tally.answers, tally.silent))
  } catch (error) {
    say($, `the summary could not be read: ${reasonOf(error)}`)
  }
}

async function warmAll($: EngineInterface): Promise<void> {
  try {
    const call = await askAll($)
    say(
      $,
      `asked every open chat to refresh · summary in ${String(SUMMARY_AFTER_MS / 1000)}s`,
    )
    $.clock.after(SUMMARY_AFTER_MS, () => {
      void tellAll($, call)
    })
  } catch (error) {
    say($, `the open chats could not be asked: ${reasonOf(error)}`)
  }
}

async function serveCall($: EngineInterface, now: number): Promise<boolean> {
  const call = callOf(await $.store.get(CALL_KEY))
  if (call === undefined || call.id === servedCallId || !isOpen(call, now)) {
    return false
  }
  servedCallId = call.id
  const key = answerKey(call, await $.session.id())
  const working: Answer = {
    id: call.id,
    at: now,
    state: 'working',
    usd: 0,
    ...(await chatOf($)),
  }
  await $.store.set(key, working)
  const result = await warmOnDemand($, 'all')
  const answer: Answer = { ...working, ...result, at: await $.clock.now() }
  await $.store.set(key, answer)
  return true
}

async function readPricePage(
  $: EngineInterface,
  now: number,
): Promise<PriceTable> {
  const page = await $.http.fetch(PRICE_PAGE)
  if (!page.ok) {
    throw new Error(`it answered HTTP ${String(page.status)}`)
  }
  return priceTableOn(page.text, now)
}

function tellPriceProblem($: EngineInterface, problem: string): void {
  if (problem !== toldPriceProblem) {
    toldPriceProblem = problem
    say($, `no price from Anthropic's price page: ${problem} · next try in 1h`)
  }
}

async function askPricePage(
  $: EngineInterface,
  now: number,
  model: string,
): Promise<void> {
  let table: PriceTable
  try {
    table = await readPricePage($, now)
  } catch (error) {
    tellPriceProblem($, reasonOf(error))
    return
  }
  usePrices(table)
  if (!hasPrice(model)) {
    tellPriceProblem($, `it does not list ${model} yet`)
  }
  const found: KeptPrices = { askedAt: now, table }
  await $.store.set(PRICES_KEY, found)
  await note($, { event: 'prices', model, isListed: hasPrice(model) })
}

async function findPrice(
  $: EngineInterface,
  now: number,
  model: string,
): Promise<void> {
  const held = await $.store.get(PRICES_KEY, { isVersioned: true })
  const kept = keptPricesOf(held.value)
  if (kept?.table !== undefined) {
    usePrices(kept.table)
  }
  const askedAgo = kept === undefined ? Infinity : now - kept.askedAt
  if (hasPrice(model) || (askedAgo >= 0 && askedAgo < PRICE_PAGE_ASK_MS)) {
    return
  }
  const claim = await $.store.set(
    PRICES_KEY,
    { ...kept, askedAt: now },
    { ifVersion: held.version },
  )
  if (claim.isSet) {
    await askPricePage($, now, model)
  }
}

async function priceModel(
  $: EngineInterface,
  now: number,
  model: string,
): Promise<void> {
  const readAgo = pricesReadAt === undefined ? Infinity : now - pricesReadAt
  const isRecent = readAgo >= 0 && readAgo < PRICES_READ_MS
  if (
    isFindingPrice ||
    isRecent ||
    hasPrice(model) ||
    !model.includes('claude-')
  ) {
    return
  }
  isFindingPrice = true
  pricesReadAt = now
  try {
    await findPrice($, now, model)
  } catch (error) {
    $.ui.log(`the kept prices failed: ${reasonOf(error)}`, { to: 'debug' })
  } finally {
    isFindingPrice = false
  }
  await draw($)
}

function hasBeenAwake(now: number): boolean {
  if (lastTickAt === undefined || now - lastTickAt > SLEEP_GAP_MS) {
    awakeSince = now
  }
  lastTickAt = now
  return now - awakeSince >= AWAKE_BEFORE_REFRESH_MS
}

async function tick($: EngineInterface): Promise<void> {
  const tickedAt = await $.clock.now()
  const isAwake = hasBeenAwake(tickedAt)
  await beat($, tickedAt).catch((error: unknown) => {
    $.ui.log(`could not write that this chat is open: ${reasonOf(error)}`, {
      to: 'debug',
    })
  })
  const hasServed = await serveCall($, tickedAt).catch((error: unknown) => {
    $.ui.log(`a call to refresh every chat failed: ${reasonOf(error)}`, {
      to: 'debug',
    })
    return true
  })
  const now = hasServed ? await $.clock.now() : tickedAt
  const current = await read($, track)
  if (current !== null) {
    void priceModel($, now, current.model)
  }
  const gap = current === null ? undefined : gapOf(current)
  const isDue =
    gap !== undefined && judge(gap, settings, now).kind === 'refresh'
  if (isDue && isAwake && mainRequests === 0 && !isRefreshing) {
    await refresh($, 'timer')
    return
  }
  await drawAt($, now, current)
}

async function start($: EngineInterface): Promise<void> {
  if (ticker !== undefined) {
    return
  }
  ticker = $.clock.every(TICK_MS, () => {
    void tick($)
  })
  await changeOverrides($, stored => stored).catch(async (error: unknown) => {
    $.ui.log(`the kept settings could not be cleaned: ${reasonOf(error)}`, {
      to: 'debug',
    })
    overrides = overridesOf(await $.store.get(OVERRIDES_KEY))
    applyOverrides()
  })
  const prices = keptPricesOf(await $.store.get(PRICES_KEY))?.table
  if (prices !== undefined) {
    usePrices(prices)
  }
  forkTtl = await readForkTtl($)
  const compaction = await $.settings.read({ key: 'idleCompaction' })
  settings = {
    ...settings,
    waitsForIdleCompaction: compaction !== false,
  }
  const now = await $.clock.now()
  await update($, track, current =>
    current === null ? null : afterLostRefresh(current, now),
  )
  void loadBook($)
    .then(async () => {
      shownStatus = undefined
      await draw($)
    })
    .catch((error: unknown) => {
      $.ui.log(`could not read the stored stats: ${String(error)}`, {
        to: 'debug',
      })
    })
  await draw($)
}

export const register: Register = (on, options) => {
  base = settingsOf(options)
  settings = base

  on('session.start', async ($, e, next) => {
    if ((await $.session.surfaces()).length > 0) {
      await start($)
    }
    await $.command.register({
      name: PANE,
      description:
        'Show or hide the cashwarm pane; "now" refreshes this chat\'s cache, "all" every open chat\'s',
      argumentHint: '[now|all]',
      isTerminalOnly: true,
      immediate: true,
    })
    await $.command.register({
      name: ALL_COMMAND,
      description:
        'Refresh the cache of every open chat once and print a summary; made for claude -p',
      isHidden: true,
    })
    return next(e)
  })

  on('command.run', { command: ALL_COMMAND }, async $ => {
    if ((await $.session.surfaces()).length > 0) {
      await warmAll($)
      return {}
    }
    const call = await askAll($)
    await $.clock.sleep(HEADLESS_WAIT_MS)
    const tally = await gather($, call)
    return {
      text: reportOf(tally.answers, tally.silent),
      isTextDisplayOnly: true,
    }
  })

  on('command.run', { command: PANE }, async ($, e) => {
    const word = e.args.trim()
    if (word === 'now') {
      startNow($)
      return {}
    }
    if (word === 'all') {
      await warmAll($)
      return {}
    }
    if (word !== '') {
      say($, USAGE)
      return {}
    }
    const shown = await read($, look)
    if (shown.isPaneOpen) {
      await closePane($)
    } else {
      await openPane($)
    }
    $.ui.toast(shown.isPaneOpen ? 'pane closed' : 'pane opened', {
      place: 'bar',
      key: PANE,
    })
    return {}
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    await setLook($, { isPaneOpen: false, isResetArmed: false })
    return next(e)
  })

  on(
    'ui.render',
    { component: 'AbovePrompt', surface: ['desktop', 'vscode'] },
    async ($, e) => bandRow($.ui.resolve(e), await boardOf($), bandActions($)),
  )

  on(
    'ui.render',
    { component: 'Pane', requestId: PANE },
    async ($, e, next) => {
      const board = await boardOf($)
      if (e.surface === 'terminal') {
        return terminalPane(
          $.ui.resolve(e),
          board,
          paneActions($),
          e.props.bodyColumns,
        )
      }
      return e.surface === 'mobile'
        ? next(e)
        : richPane($.ui.resolve(e), board, paneActions($))
    },
  )

  on('command.run', { command: 'rename' }, async (_$, e, next) => {
    const result = await next(e)
    retitle()
    return result
  })

  on('session.attach', async ($, e, next) => {
    await start($)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      return yield* next(e)
    }
    const at = await $.clock.now()
    mainRequests += 1
    try {
      const response = yield* next(e)
      if (response.usage !== null && ticker !== undefined) {
        await settle($, at, e.model, response.usage).catch((error: unknown) => {
          $.ui.log(`could not record a response: ${String(error)}`, {
            to: 'debug',
          })
        })
      }
      return response
    } finally {
      mainRequests -= 1
    }
  })

  on('turn.complete', { reason: 'answer' }, async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, track, current =>
        current === null ? null : afterTurn(current),
      )
      isChatStale = true
    }
    return next(e)
  })

  on('session.load', async ($, e, next) => {
    const result = await next(e)
    const isRewind =
      result.skip === undefined &&
      e.id !== undefined &&
      e.messages !== undefined
    if (!isRewind) {
      return result
    }
    if (e.messages.length === 0) {
      await endGap($, 'load')
      return result
    }
    await update($, track, current =>
      current === null ? null : afterRewind(current),
    )
    await note($, { event: 'rewind', messages: e.messages.length })
    await draw($)
    return result
  })

  on(
    'session.compact',
    { trigger: ['manual', 'auto', 'plugin'] },
    async ($, e, next) => {
      const result = await next(e)
      if (e.agentId === undefined && result.messages !== undefined) {
        await endGap($, 'compact')
      }
      return result
    },
  )

  on('classic.PostModelSwitch', async ($, e, next) => {
    await endGap($, 'model')
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await endGap($, e.reason)
    hasEnded = true
    await $.store.delete(`${OPEN_KEY_PREFIX}${e.sessionId}`)
    return next(e)
  })

  on(
    'classic.SessionStart',
    { source: ['clear', 'resume', 'fork'] },
    async ($, e, next) => {
      shownStatus = undefined
      logPath = undefined
      logLines.length = 0
      retitle()
      await loadBook($)
      await draw($)
      return next(e)
    },
  )
}
