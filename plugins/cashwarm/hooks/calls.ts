import type { Refusal } from './track'

export interface Call {
  readonly id: string
  readonly at: number
}

export type AnswerState =
  | 'working'
  | 'refreshed'
  | 'missed'
  | 'reset'
  | 'failed'
  | 'unavailable'
  | Refusal

export interface Result {
  readonly state: AnswerState
  readonly usd: number
}

export interface Ending extends Result {
  readonly state: Exclude<AnswerState, 'working'>
}

export interface Chat {
  readonly title: string
  readonly dir: string
}

export interface Titles {
  readonly custom?: string
  readonly generated?: string
}

export interface Named extends Result, Chat {}

export interface Answer extends Named {
  readonly id: string
  readonly at: number
}

export interface Beat extends Chat {
  readonly at: number
}

interface Line {
  readonly words: string
  readonly chat: Chat
}

interface Group {
  readonly words: string
  readonly lines: readonly Line[]
}

export const CALL_KEY = 'call'
export const ANSWER_KEY_PREFIX = 'answer:'
export const CALL_MAX_AGE_MS = 30 * 1000
export const ANSWER_KEEP_MS = 60 * 1000
export const OPEN_KEY_PREFIX = 'open:'
export const BEAT_MS = 60 * 1000
export const OPEN_KEEP_MS = 3 * BEAT_MS
const TITLE_ROW_KEYS: Readonly<
  Record<keyof Titles, readonly [type: string, field: string]>
> = {
  custom: ['custom-title', 'customTitle'],
  generated: ['ai-title', 'aiTitle'],
}
export const TITLE_ROWS = `^[{]"type":"(${Object.values(TITLE_ROW_KEYS)
  .map(([type]) => type)
  .join('|')})"`
const UNNAMED = 'unnamed chat'
const NO_TITLE = '-'
const TITLE_MAX = 32
const TITLE_ROW: Readonly<Record<keyof Titles, RegExp>> = {
  custom: rowPattern('custom'),
  generated: rowPattern('generated'),
}
const ONE_CENT_USD = 0.01
const NO_ANSWER = 'no open chat answered'
const SILENT_WORDS = 'did not answer'

const WASTED_WORDS = {
  missed: 'found the cache gone',
  reset: 'reset during the refresh',
} as const satisfies Partial<Record<AnswerState, string>>

const UNPAID_WORDS: Readonly<
  Record<Exclude<AnswerState, 'refreshed' | keyof typeof WASTED_WORDS>, string>
> = {
  working: 'still refreshing',
  failed: 'failed',
  unavailable: 'not available',
  fresh: 'already fresh',
  cold: 'cold',
  gone: 'cache gone',
  unfinished: 'no finished turn',
  single: 'only one request on this cache',
  busy: 'busy',
  nothing: 'nothing cached',
}

const UNPAID_TEXT: Readonly<
  Record<Exclude<keyof typeof UNPAID_WORDS, 'working'>, string>
> = {
  failed: 'the refresh failed',
  unavailable: 'refresh not available here',
  fresh: 'not refreshed: the cache was warmed less than a minute ago',
  cold: 'not refreshed: the cache is cold, a refresh would re-write the whole conversation',
  gone: 'not refreshed: an earlier refresh found the cache gone',
  unfinished: 'not refreshed: no finished turn to refresh from yet',
  single:
    'not refreshed: one request on this cache so far, a refresh would re-write about half of it',
  busy: 'not refreshed: a request is in flight, and it refreshes the cache itself',
  nothing: 'not refreshed: nothing is cached in this chat yet',
}

function isState(value: unknown): value is AnswerState {
  return (
    value === 'refreshed' ||
    (typeof value === 'string' &&
      (Object.hasOwn(WASTED_WORDS, value) ||
        Object.hasOwn(UNPAID_WORDS, value)))
  )
}

function rowPattern(kind: keyof Titles): RegExp {
  const [type, field] = TITLE_ROW_KEYS[kind]
  return new RegExp(`^[{]"type":"${type}","${field}":("(?:[^"\\\\]|\\\\.)*")`)
}

function textIn(stored: object, field: string): string {
  const text: unknown = Reflect.get(stored, field)
  return typeof text === 'string' ? text : ''
}

function chatIn(stored: object): Chat {
  return { title: textIn(stored, 'title'), dir: textIn(stored, 'dir') }
}

function lastTitle(
  rows: readonly string[],
  kind: keyof Titles,
): string | undefined {
  const quoted = rows
    .map(row => TITLE_ROW[kind].exec(row)?.[1])
    .findLast(Boolean)
  const title: unknown = quoted === undefined ? undefined : JSON.parse(quoted)
  return typeof title === 'string' && title.trim() !== ''
    ? title.trim()
    : undefined
}

export function titlesIn(transcriptRows: string): Titles {
  const rows = transcriptRows.split('\n')
  const custom = lastTitle(rows, 'custom')
  const generated = lastTitle(rows, 'generated')
  return {
    ...(custom === undefined ? {} : { custom }),
    ...(generated === undefined ? {} : { generated }),
  }
}

export function titleOf(titles: Titles): string {
  const title = titles.custom ?? titles.generated ?? ''
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title
}

export function dirOf(root: string, home: string | undefined): string {
  const isInHome =
    home !== undefined &&
    home !== '' &&
    (root === home || root.startsWith(`${home}/`))
  return isInHome ? `~${root.slice(home.length)}` : root
}

function labelOf(chat: Chat): string {
  const folder = chat.dir.split(/[\\/]/).findLast(part => part !== '')
  if (folder === undefined) {
    return chat.title === '' ? UNNAMED : chat.title
  }
  return chat.title === '' ? folder : `${chat.title} [${folder}]`
}

export function answerKey(call: Call, sessionId: string): string {
  return `${ANSWER_KEY_PREFIX}${call.id}/${sessionId}`
}

export function answererOf(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1)
}

export function callOf(stored: unknown): Call | undefined {
  if (typeof stored !== 'object' || stored === null) {
    return undefined
  }
  const id: unknown = Reflect.get(stored, 'id')
  const at: unknown = Reflect.get(stored, 'at')
  return typeof id === 'string' && typeof at === 'number'
    ? { id, at }
    : undefined
}

export function answerOf(stored: unknown): Answer | undefined {
  const call = callOf(stored)
  if (typeof stored !== 'object' || stored === null || call === undefined) {
    return undefined
  }
  const state: unknown = Reflect.get(stored, 'state')
  const usd: unknown = Reflect.get(stored, 'usd')
  return isState(state) && typeof usd === 'number'
    ? { ...call, state, usd, ...chatIn(stored) }
    : undefined
}

export function beatOf(stored: unknown): Beat | undefined {
  if (typeof stored !== 'object' || stored === null) {
    return undefined
  }
  const at: unknown = Reflect.get(stored, 'at')
  return typeof at === 'number' ? { at, ...chatIn(stored) } : undefined
}

export function isBeating(beat: Beat | undefined, now: number): boolean {
  return beat !== undefined && now - beat.at < OPEN_KEEP_MS
}

export function isOpen(call: Call, now: number): boolean {
  return now - call.at < CALL_MAX_AGE_MS
}

function dollars(amount: number): string {
  const isUnderOneCent = amount > 0 && amount < ONE_CENT_USD
  return `$${amount.toFixed(isUnderOneCent ? 4 : 2)}`
}

export function resultText(result: Ending, warmUntil: string): string {
  if (result.state === 'refreshed') {
    return `refreshed ≈ ${dollars(result.usd)} · warm until ${warmUntil}`
  }
  if (result.state === 'missed') {
    return `the refresh found the cache gone and re-wrote the conversation ≈ ${dollars(result.usd)}`
  }
  return result.state === 'reset'
    ? `the conversation was reset during the refresh ≈ ${dollars(result.usd)}`
    : UNPAID_TEXT[result.state]
}

function paidGroup(
  paid: readonly Named[],
  head: (count: number) => string,
  each: string,
): Group[] {
  const spent = paid.reduce((sum, answer) => sum + answer.usd, 0)
  return paid.length === 0
    ? []
    : [
        {
          words: `${head(paid.length)} ≈ ${dollars(spent)}`,
          lines: paid.map(answer => ({
            words: `${each} ≈ ${dollars(answer.usd)}`,
            chat: answer,
          })),
        },
      ]
}

function unpaidGroup(words: string, chats: readonly Chat[]): Group {
  return {
    words: `${String(chats.length)} ${words}`,
    lines: chats.map(chat => ({ words, chat })),
  }
}

function groupsOf(answers: readonly Named[], silent: readonly Chat[]): Group[] {
  const refreshed = paidGroup(
    answers.filter(answer => answer.state === 'refreshed'),
    count => `refreshed ${String(count)} ${count === 1 ? 'chat' : 'chats'}`,
    'refreshed',
  )
  const wasted = Object.entries(WASTED_WORDS).flatMap(([state, words]) =>
    paidGroup(
      answers.filter(answer => answer.state === state),
      count => `${String(count)} ${words}`,
      words,
    ),
  )
  const unpaid = Object.entries(UNPAID_WORDS)
    .map(([state, words]) =>
      unpaidGroup(
        words,
        answers.filter(answer => answer.state === state),
      ),
    )
    .filter(group => group.lines.length > 0)
  return [
    ...(refreshed.length === 0
      ? [{ words: 'refreshed 0 chats', lines: [] }]
      : refreshed),
    ...wasted,
    ...unpaid,
    ...(silent.length === 0 ? [] : [unpaidGroup(SILENT_WORDS, silent)]),
  ]
}

export function summaryOf(
  answers: readonly Named[],
  silent: readonly Chat[],
): string {
  if (answers.length === 0 && silent.length === 0) {
    return NO_ANSWER
  }
  return groupsOf(answers, silent)
    .map(group =>
      group.lines.length === 0
        ? group.words
        : `${group.words} (${group.lines.map(line => labelOf(line.chat)).join(', ')})`,
    )
    .join(' · ')
}

export function reportOf(
  answers: readonly Named[],
  silent: readonly Chat[],
): string {
  if (answers.length === 0 && silent.length === 0) {
    return NO_ANSWER
  }
  const groups = groupsOf(answers, silent)
  const lines = groups.flatMap(group => group.lines)
  const titled = lines.map(line => ({
    words: line.words,
    title: line.chat.title === '' ? NO_TITLE : line.chat.title,
    dir: line.chat.dir,
  }))
  const wordsWidth = Math.max(...titled.map(line => line.words.length))
  const titleWidth = Math.max(...titled.map(line => line.title.length))
  return [
    groups.map(group => group.words).join(' · '),
    ...titled.map(line =>
      `  ${line.words.padEnd(wordsWidth)}  ${line.title.padEnd(titleWidth)}  ${line.dir}`.trimEnd(),
    ),
  ].join('\n')
}
