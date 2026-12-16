import type { Row, ToolState } from '../types'
import type { Line, Span } from './markdown'
import { cellsOf, cutTo, linesOf, wrapOf } from './markdown'

export type Thread = Readonly<{
  rows: readonly Row[]
  streamed: string
  isRunning: boolean
  skipped: number
}>

export type Item =
  | Readonly<{ kind: 'line'; spans: Line; hasCaret?: true }>
  | Readonly<{
      kind: 'tool'
      id: string
      state: ToolState
      text: string
      fold: 'none' | 'folded' | 'open'
    }>
  | Readonly<{ kind: 'copy'; row: number }>
  | Readonly<{ kind: 'working' }>

type Block = Row['kind'] | 'streamed' | 'working'

const MARK_CELLS = 2
const FOLD_CELLS = 2
const CACHE_LIMIT = 200
const PROPS_CHARACTERS = 100_000
const PROPS_HEADROOM = 200
const THREAD_CHARACTERS = PROPS_CHARACTERS - PROPS_HEADROOM
const CUT = '…'
const SKIPPED_NOTE = 'The start of this chat is too long to show here.'
const STATE_NOTES: Readonly<Record<ToolState, string>> = {
  runs: '',
  done: '',
  failed: '',
  refused: ' (refused)',
  stopped: ' (stopped)',
}
const BLANK: Item = { kind: 'line', spans: [] }

const answers = new Map<string, readonly Line[]>()

function lineItem(spans: Line): Item {
  return { kind: 'line', spans }
}

function textOf(spans: Line): string {
  return spans.map(span => span.text).join('')
}

function answerLinesOf(text: string, width: number): readonly Line[] {
  const key = `${String(width)}\n${text}`
  const known = answers.get(key)
  if (known !== undefined) {
    return known
  }
  if (answers.size >= CACHE_LIMIT) {
    answers.clear()
  }
  const lines = linesOf(text, width)
  answers.set(key, lines)
  return lines
}

function hung(spans: Line, width: number, first: Span, rest: Span): Item[] {
  return wrapOf(spans, width - cellsOf(first.text)).map((line, index) => ({
    kind: 'line',
    spans: [index === 0 ? first : rest, ...line],
  }))
}

export function toolTextOf(row: Extract<Row, { kind: 'tool' }>): string {
  return `${row.label}${STATE_NOTES[row.state]}`
}

function toolItems(
  row: Extract<Row, { kind: 'tool' }>,
  width: number,
  unfolded: readonly string[],
): Item[] {
  const full = toolTextOf(row)
  const room = width - MARK_CELLS
  if (cellsOf(full) <= room) {
    return [
      { kind: 'tool', id: row.id, state: row.state, text: full, fold: 'none' },
    ]
  }
  const isOpen = unfolded.includes(row.id)
  const head: Item = {
    kind: 'tool',
    id: row.id,
    state: row.state,
    text: cutTo(full, room - FOLD_CELLS),
    fold: isOpen ? 'open' : 'folded',
  }
  if (!isOpen) {
    return [head]
  }
  return [
    head,
    ...hung([{ text: full, dim: true }], width, { text: '  ' }, { text: '  ' }),
  ]
}

function sizeOf(value: unknown): number {
  return JSON.stringify(value).length
}

function isLowSurrogate(text: string): boolean {
  const code = text.charCodeAt(0)
  return code >= 0xdc00 && code <= 0xdfff
}

function tailOf(text: string, room: number): string {
  let tail = text
  for (
    let over = sizeOf(CUT + tail) - room;
    over > 0 && tail !== '';
    over = sizeOf(CUT + tail) - room
  ) {
    tail = tail.slice(over)
    if (isLowSurrogate(tail)) {
      tail = tail.slice(1)
    }
  }
  return CUT + tail
}

export function fittedOf(
  rows: readonly Row[],
  streamed: string,
  isRunning: boolean,
): Thread {
  const others = sizeOf({ rows: [], streamed: '', isRunning, skipped: 0 })
  const shownStreamed =
    others + sizeOf(streamed) > THREAD_CHARACTERS
      ? tailOf(streamed, THREAD_CHARACTERS - others)
      : streamed
  const fixed = others - sizeOf('') + sizeOf(shownStreamed)
  const sizes = rows.map(row => sizeOf(row) + 1)
  let total = fixed + sizes.reduce((sum, size) => sum + size, 0)
  let skipped = 0
  while (total > THREAD_CHARACTERS && skipped < rows.length) {
    total -= sizes[skipped] ?? 0
    skipped += 1
  }
  const last = rows.at(-1)
  if (skipped === rows.length && last !== undefined && last.kind !== 'tool') {
    const room = THREAD_CHARACTERS - fixed - sizeOf({ ...last, text: '' })
    return {
      rows: [{ ...last, text: tailOf(last.text, room) }],
      streamed: shownStreamed,
      isRunning,
      skipped: rows.length - 1,
    }
  }
  return {
    rows: rows.slice(skipped),
    streamed: shownStreamed,
    isRunning,
    skipped,
  }
}

function streamedItems(text: string, width: number): Item[] {
  const items = linesOf(text, width).map(lineItem)
  const last = items.at(-1)
  if (last?.kind === 'line' && cellsOf(textOf(last.spans)) < width) {
    return [...items.slice(0, -1), { ...last, hasCaret: true }]
  }
  return [...items, { kind: 'line', spans: [], hasCaret: true }]
}

export function itemsOf(
  thread: Thread,
  width: number,
  unfolded: readonly string[],
): readonly Item[] {
  if (width < 1) {
    return []
  }
  const items: Item[] =
    thread.skipped > 0
      ? wrapOf([{ text: SKIPPED_NOTE, dim: true }], width).map(lineItem)
      : []
  let previous: Block | undefined = thread.skipped > 0 ? 'note' : undefined
  const open = (block: Block): void => {
    if (previous !== undefined && !(block === 'tool' && previous === 'tool')) {
      items.push(BLANK)
    }
    previous = block
  }
  thread.rows.forEach((row, index) => {
    open(row.kind)
    if (row.kind === 'you') {
      items.push(
        ...hung(
          [{ text: row.text, bold: true }],
          width,
          { text: '› ', bold: true, tone: 'accent' },
          { text: '  ' },
        ),
      )
      return
    }
    if (row.kind === 'tool') {
      items.push(...toolItems(row, width, unfolded))
      return
    }
    if (row.kind === 'answer') {
      items.push(...answerLinesOf(row.text, width).map(lineItem), {
        kind: 'copy',
        row: thread.skipped + index,
      })
      return
    }
    items.push(...wrapOf([{ text: row.text, dim: true }], width).map(lineItem))
  })
  if (thread.streamed !== '') {
    open('streamed')
    items.push(...streamedItems(thread.streamed, width))
  } else if (
    thread.isRunning &&
    !thread.rows.some(row => row.kind === 'tool' && row.state === 'runs')
  ) {
    open('working')
    items.push({ kind: 'working' })
  }
  return items
}
