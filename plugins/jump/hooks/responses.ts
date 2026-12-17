export type Direction = 'previous' | 'next'

export interface Message {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly uuid?: string
  readonly toolResults?: readonly unknown[]
}

export interface Row {
  readonly id: string | undefined
  readonly isPrompt: boolean
  readonly firstLine: string
}

export interface Stop {
  readonly id: string
  readonly firstLine: string
}

export interface ShownRows {
  readonly first: number
  readonly last: number
  readonly of: number
}

export type Sighting =
  | {
      readonly kind: 'shown'
      readonly at: number
      readonly isStartShown: boolean
      readonly isEndShown: boolean
    }
  | {
      readonly kind: 'left'
      readonly at: number
      readonly side: 'above' | 'below'
    }

export interface Jump {
  readonly id: string
  readonly at: number
}

export interface View {
  readonly sightings: ReadonlyMap<string, Sighting>
  readonly isAtBottom: boolean
  readonly jumped: Jump | undefined
}

interface Position {
  readonly index: number
  readonly start: 'at-top' | 'on-screen' | 'above'
}

export type Target =
  | { readonly kind: 'stop'; readonly index: number }
  | { readonly kind: 'bottom' }
  | { readonly kind: 'none' }

const ROWS_KEPT = 16_384
const FIRST_LINE_MAX = 200
const LEADING_MARKDOWN_MARK = /^(?:#{1,6}|[-*+>])\s+/
const BLANK_ROWS_ABOVE_A_MESSAGE = 1
const ONE_SCROLL_MS = 300

export function firstLineOf(text: string): string {
  const line = text
    .split('\n')
    .map(one => one.trim())
    .find(one => one !== '')
  return (line ?? '')
    .replace(LEADING_MARKDOWN_MARK, '')
    .slice(0, FIRST_LINE_MAX)
}

export function rowOf(message: Message): Row {
  const isUser = message.role === 'user'
  return {
    id: message.uuid,
    isPrompt: isUser && (message.toolResults ?? []).length === 0,
    firstLine: isUser ? '' : firstLineOf(message.text),
  }
}

export function joined(known: readonly Row[], read: readonly Row[]): Row[] {
  const readIds = new Set(read.flatMap(row => row.id ?? []))
  const firstReadAgain = known.findIndex(
    row => row.id !== undefined && readIds.has(row.id),
  )
  const stillTrue =
    firstReadAgain === -1 ? known : known.slice(0, firstReadAgain)
  return [...stillTrue, ...read].slice(-ROWS_KEPT)
}

function stopOf(row: Row): Stop | undefined {
  return row.id === undefined || row.firstLine === ''
    ? undefined
    : { id: row.id, firstLine: row.firstLine }
}

export function stopsOf(rows: readonly Row[]): Stop[] {
  return rows.flatMap(row => stopOf(row) ?? [])
}

export interface Bar {
  readonly index: number
  readonly total: number
  readonly previous: Stop | undefined
  readonly next: Stop | undefined
}

export function barOf(
  stops: readonly Stop[],
  id: string | undefined,
): Bar | undefined {
  const index = stops.findIndex(stop => stop.id === id)
  return index === -1
    ? undefined
    : {
        index,
        total: stops.length,
        previous: stops[index - 1],
        next: stops[index + 1],
      }
}

export function sightingAtTop(
  previous: Sighting | undefined,
  at: number,
): Sighting {
  return {
    kind: 'shown',
    at,
    isStartShown: true,
    isEndShown: previous?.kind === 'shown' && previous.isEndShown,
  }
}

export function sightingsAfterJump(
  stops: readonly Stop[],
  sightings: ReadonlyMap<string, Sighting>,
  id: string,
  at: number,
): (readonly [string, Sighting])[] {
  const index = stops.findIndex(stop => stop.id === id)
  const aboveTheTop = stops
    .slice(0, Math.max(index, 0))
    .flatMap((stop): (readonly [string, Sighting])[] => {
      const sighting = sightings.get(stop.id)
      return sighting?.kind === 'shown'
        ? [[stop.id, { kind: 'left', at: sighting.at, side: 'above' }]]
        : []
    })
  return [...aboveTheTop, [id, sightingAtTop(sightings.get(id), at)]]
}

export function sightingOf(
  previous: Sighting | undefined,
  rows: ShownRows | null,
  at: number,
): Sighting | undefined {
  if (rows !== null) {
    return {
      kind: 'shown',
      at,
      isStartShown: rows.first <= BLANK_ROWS_ABOVE_A_MESSAGE,
      isEndShown: rows.last >= rows.of - 1,
    }
  }
  if (previous?.kind !== 'shown') {
    return previous
  }
  const wentDown = previous.isStartShown && !previous.isEndShown
  return { kind: 'left', at, side: wentDown ? 'below' : 'above' }
}

export function jumpAfter(
  jumped: Jump | undefined,
  id: string,
  rows: ShownRows | null,
): Jump | undefined {
  const hasLostItsStart =
    rows !== null && rows.first > BLANK_ROWS_ABOVE_A_MESSAGE
  return jumped?.id === id && hasLostItsStart ? undefined : jumped
}

interface Seen {
  readonly index: number
  readonly sighting: Sighting
}

function startOf(
  stop: Stop,
  sighting: Sighting,
  view: View,
): Position['start'] {
  if (sighting.kind !== 'shown' || !sighting.isStartShown) {
    return 'above'
  }
  return view.jumped?.id === stop.id ? 'at-top' : 'on-screen'
}

function topOfRun(stops: readonly Stop[], view: View, from: Seen): Position {
  let top = from
  for (let index = from.index - 1; index >= 0; index -= 1) {
    const sighting = view.sightings.get(stops[index]?.id ?? '')
    if (sighting?.kind !== 'shown') {
      break
    }
    top = { index, sighting }
  }
  const stop = stops[top.index]
  return {
    index: top.index,
    start: stop === undefined ? 'above' : startOf(stop, top.sighting, view),
  }
}

function positionOf(stops: readonly Stop[], view: View): Position {
  const seen: Seen[] = stops.flatMap((stop, index) => {
    const sighting = view.sightings.get(stop.id)
    return sighting === undefined ? [] : [{ index, sighting }]
  })
  const afterAll: Position = { index: stops.length - 1, start: 'above' }
  if (view.isAtBottom) {
    const last = seen.at(-1)
    return last?.index === stops.length - 1 && last.sighting.kind === 'shown'
      ? topOfRun(stops, view, last)
      : afterAll
  }
  const newest = Math.max(...seen.map(one => one.sighting.at))
  const lastScroll = seen.filter(
    one => one.sighting.at >= newest - ONE_SCROLL_MS,
  )
  const shown = lastScroll.find(one => one.sighting.kind === 'shown')
  if (shown !== undefined) {
    return topOfRun(stops, view, shown)
  }
  const left = lastScroll.reduce<Seen | undefined>(
    (latest, one) =>
      latest === undefined || one.sighting.at >= latest.sighting.at
        ? one
        : latest,
    undefined,
  )
  if (left?.sighting.kind !== 'left') {
    return afterAll
  }
  return {
    index: left.sighting.side === 'above' ? left.index : left.index - 1,
    start: 'above',
  }
}

function targetAt(stops: readonly Stop[], index: number): Target | undefined {
  return index >= 0 && index < stops.length
    ? { kind: 'stop', index }
    : undefined
}

export function targetOf(
  stops: readonly Stop[],
  view: View,
  direction: Direction,
): Target {
  const position = positionOf(stops, view)
  if (direction === 'next') {
    const index =
      position.start === 'on-screen' ? position.index : position.index + 1
    return view.isAtBottom
      ? { kind: 'bottom' }
      : (targetAt(stops, index) ?? { kind: 'bottom' })
  }
  const index = position.start === 'above' ? position.index : position.index - 1
  return targetAt(stops, index) ?? { kind: 'none' }
}
