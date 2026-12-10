import type { Refusal } from './track'

export interface Call {
  readonly id: string
  readonly at: number
}

export type AnswerState =
  'working' | 'refreshed' | 'missed' | 'failed' | 'unavailable' | Refusal

export interface Result {
  readonly state: AnswerState
  readonly usd: number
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
export const TITLE_ROWS = '^[{]"type":"(ai-title|custom-title)"'
const UNNAMED = 'unnamed chat'
const NO_TITLE = '-'
const TITLE_MAX = 32
const TITLE_ROW: Readonly<Record<keyof Titles, RegExp>> = {
  custom: /^[{]"type":"custom-title","customTitle":("(?:[^"\\]|\\.)*")/,
  generated: /^[{]"type":"ai-title","aiTitle":("(?:[^"\\]|\\.)*")/,
}
const ONE_CENT_USD = 0.01
const NO_ANSWER = 'no open chat answered'
const SILENT_WORDS = 'did not answer'

const UNPAID_WORDS: Readonly<
  Record<Exclude<AnswerState, 'refreshed' | 'missed'>, string>
> = {
  working: 'still refreshing',
  failed: 'failed',
  unavailable: 'not available',
  fresh: 'already fresh',
  cold: 'cold',
  gone: 'cache gone',
  unfinished: 'no finished turn',
  single: 'only one request so far',
  busy: 'busy',
  nothing: 'nothing cached',
}

const UNPAID_TEXT: Readonly<Record<keyof typeof UNPAID_WORDS, string>> = {
  working: 'a refresh is still running',
  failed: 'the refresh failed',
  unavailable: 'refresh not available here',
  fresh: 'not refreshed: the cache was warmed less than a minute ago',
  cold: 'not refreshed: the cache is cold, a refresh would re-write the whole conversation',
  gone: 'not refreshed: an earlier refresh found the cache gone',
  unfinished: 'not refreshed: no finished turn to refresh from yet',
  single:
    'not refreshed: one request so far, a refresh would re-write about half of the conversation',
  busy: 'not refreshed: a request is in flight, and it refreshes the cache itself',
  nothing: 'not refreshed: nothing is cached in this chat yet',
}

function isState(value: unknown): value is AnswerState {
  return (
    value === 'refreshed' ||
    value === 'missed' ||
    (typeof value === 'string' && Object.hasOwn(UNPAID_WORDS, value))
  )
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
  const isUnderHome =
    home !== undefined && home !== '' && root.startsWith(`${home}/`)
  return isUnderHome ? `~${root.slice(home.length)}` : root
}

function labelOf(chat: Chat): string {
  const folder = chat.dir.split(/[\\/]/).findLast(part => part !== '')
  if (folder === undefined) {
    return chat.title === '' ? UNNAMED : chat.title
  }
  return chat.title === '' ? folder : `${chat.title} [${folder}]`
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

export function resultText(result: Result, warmUntil: string): string {
  if (result.state === 'refreshed') {
    return `refreshed ≈ ${dollars(result.usd)} · warm until ${warmUntil}`
  }
  return result.state === 'missed'
    ? `the refresh found the cache gone and re-wrote the conversation ≈ ${dollars(result.usd)}`
    : UNPAID_TEXT[result.state]
}

function paidGroup(
  answers: readonly Named[],
  state: AnswerState,
  head: (count: number) => string,
  each: string,
): Group[] {
  const paid = answers.filter(answer => answer.state === state)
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
    answers,
    'refreshed',
    count => `refreshed ${String(count)} ${count === 1 ? 'chat' : 'chats'}`,
    'refreshed',
  )
  const missed = paidGroup(
    answers,
    'missed',
    count => `${String(count)} found the cache gone`,
    'found the cache gone',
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
    ...missed,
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
