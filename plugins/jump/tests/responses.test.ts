import { describe, expect, test } from 'claude-code/testing'

import type { Message, Sighting, Stop, View } from '../hooks/responses'
import {
  barOf,
  firstLineOf,
  jumpAfter,
  rowOf,
  sightingAtTop,
  sightingOf,
  sightingsAfterJump,
  stopsOf,
  targetOf,
} from '../hooks/responses'

const TURNS: readonly Message[] = [
  { role: 'user', text: 'Find the bug', uuid: 'u1' },
  { role: 'assistant', text: '', uuid: 'think1' },
  { role: 'assistant', text: 'I will read the log first.', uuid: 'a1' },
  { role: 'assistant', text: '', uuid: 'tool1' },
  { role: 'user', text: '', uuid: 'result1', toolResults: [{}] },
  { role: 'assistant', text: '\n## The cause\nA missing await.', uuid: 'a2' },
  { role: 'user', text: 'Fix it', uuid: 'u2' },
  { role: 'assistant', text: '', uuid: 'tool2' },
  { role: 'user', text: '', uuid: 'result2', toolResults: [{}] },
  { role: 'user', text: 'And add a test', uuid: 'u3' },
  { role: 'assistant', text: '- Fixed\n- Tested', uuid: 'a3' },
]

const STOPS: readonly Stop[] = ['a', 'b', 'c', 'd'].map(id => ({
  id,
  firstLine: `answer ${id}`,
}))

const NOW = 10_000

function shown(first: number, last: number, of: number, at = NOW): Sighting {
  const sighting = sightingOf(undefined, { first, last, of }, at)
  if (sighting === undefined) {
    throw new Error('a shown row always makes a sighting')
  }
  return sighting
}

function gone(before: Sighting, at = NOW): Sighting {
  const sighting = sightingOf(before, null, at)
  if (sighting === undefined) {
    throw new Error('a row that was shown always leaves a sighting')
  }
  return sighting
}

function view(
  seen: Readonly<Record<string, Sighting>>,
  rest: Partial<View> = {},
): View {
  return {
    sightings: new Map(Object.entries(seen)),
    isAtBottom: false,
    jumped: undefined,
    ...rest,
  }
}

describe('the stops of a conversation', () => {
  test('each text block is a stop, and no row without text', () => {
    expect(stopsOf(TURNS.map(rowOf))).toEqual([
      { id: 'a1', firstLine: 'I will read the log first.' },
      { id: 'a2', firstLine: 'The cause' },
      { id: 'a3', firstLine: 'Fixed' },
    ])
  })

  test('a turn of tool calls alone has no stop', () => {
    const toolsOnly = TURNS.slice(6, 9)

    expect(stopsOf(toolsOnly.map(rowOf))).toEqual([])
  })

  test('a row that has no id is no stop', () => {
    const rows = [rowOf({ role: 'assistant', text: 'Done.' })]

    expect(stopsOf(rows)).toEqual([])
  })

  test('the first line skips blank lines and the markdown mark', () => {
    expect(firstLineOf('\n\n  ### Plan  \nmore')).toBe('Plan')
    expect(firstLineOf('> quoted')).toBe('quoted')
    expect(firstLineOf('2 files changed')).toBe('2 files changed')
    expect(firstLineOf('x'.repeat(500))).toHaveLength(200)
  })
})

describe('what the screen reports become', () => {
  test('a row cut at its top left upwards', () => {
    expect(gone(shown(12, 33, 34))).toEqual({
      kind: 'left',
      at: NOW,
      side: 'above',
    })
  })

  test('a row cut at its bottom left downwards', () => {
    expect(gone(shown(0, 9, 34))).toEqual({
      kind: 'left',
      at: NOW,
      side: 'below',
    })
  })

  test('a row that was never shown stays unknown', () => {
    expect(sightingOf(undefined, null, NOW)).toBeUndefined()
  })
})

describe('the row beside one', () => {
  test('has the rows before and after it, its place and the count', () => {
    expect(barOf(STOPS, 'b')).toEqual({
      index: 1,
      total: 4,
      previous: STOPS[0],
      next: STOPS[2],
    })
  })

  test('there is no row past either end, and no bar of an unknown one', () => {
    expect(barOf(STOPS, 'a')?.previous).toBeUndefined()
    expect(barOf(STOPS, 'd')?.next).toBeUndefined()
    expect(barOf(STOPS, undefined)).toBeUndefined()
    expect(barOf(STOPS, 'z')).toBeUndefined()
  })
})

describe('where a key goes', () => {
  test('from the bottom, previous is the newest response', () => {
    const atBottom = view({}, { isAtBottom: true })

    expect(targetOf(STOPS, atBottom, 'previous')).toEqual({
      kind: 'stop',
      index: 3,
    })
    expect(targetOf(STOPS, atBottom, 'next')).toEqual({ kind: 'bottom' })
  })

  test('from the bottom with the newest response whole on screen, previous is the one before', () => {
    const atBottom = view({ d: shown(0, 5, 6) }, { isAtBottom: true })

    expect(targetOf(STOPS, atBottom, 'previous')).toEqual({
      kind: 'stop',
      index: 2,
    })
    expect(targetOf(STOPS, atBottom, 'next')).toEqual({ kind: 'bottom' })
  })

  test('after a jump, the keys step one response each way', () => {
    const afterJump = view(
      { b: sightingAtTop(undefined, NOW) },
      { jumped: { id: 'b', at: NOW } },
    )

    expect(targetOf(STOPS, afterJump, 'previous')).toEqual({
      kind: 'stop',
      index: 0,
    })
    expect(targetOf(STOPS, afterJump, 'next')).toEqual({
      kind: 'stop',
      index: 2,
    })
  })

  test('a jump holds while its response keeps its start on screen', () => {
    const jumped = jumpAfter({ id: 'b', at: NOW }, 'b', {
      first: 0,
      last: 14,
      of: 34,
    })
    const afterJump = view({ b: shown(0, 14, 34, NOW + 5_000) }, { jumped })

    expect(targetOf(STOPS, afterJump, 'next')).toEqual({
      kind: 'stop',
      index: 2,
    })
  })

  test('a jump ends when its response loses its start', () => {
    const jumped = { id: 'b', at: NOW }

    expect(
      jumpAfter(jumped, 'b', { first: 6, last: 26, of: 34 }),
    ).toBeUndefined()
    expect(jumpAfter(jumped, 'b', null)).toBe(jumped)
    expect(jumpAfter(jumped, 'c', null)).toBe(jumped)
  })

  test('a response that blinks off the screen right after a jump keeps it', () => {
    const back = { first: 0, last: 5, of: 6 }
    const jumped = jumpAfter(
      jumpAfter({ id: 'b', at: NOW }, 'b', null),
      'b',
      back,
    )
    const afterBlink = view({ b: shown(0, 5, 6, NOW + 140) }, { jumped })

    expect(targetOf(STOPS, afterBlink, 'next')).toEqual({
      kind: 'stop',
      index: 2,
    })
  })

  test('a jump puts the responses before it above the screen', () => {
    const sightings = new Map([
      ['a', sightingAtTop(undefined, NOW - 2_000)],
      ['c', shown(0, 5, 6, NOW - 9_000)],
    ])
    for (const [id, sighting] of sightingsAfterJump(
      STOPS,
      sightings,
      'b',
      NOW,
    )) {
      sightings.set(id, sighting)
    }
    const afterJump = view(Object.fromEntries(sightings), {
      jumped: { id: 'b', at: NOW },
    })

    expect(sightings.get('a')).toEqual({
      kind: 'left',
      at: NOW - 2_000,
      side: 'above',
    })
    expect(sightings.get('c')).toEqual(shown(0, 5, 6, NOW - 9_000))
    expect(targetOf(STOPS, afterJump, 'next')).toEqual({
      kind: 'stop',
      index: 2,
    })
    expect(targetOf(STOPS, afterJump, 'previous')).toEqual({
      kind: 'stop',
      index: 0,
    })
  })

  test('in the middle of a response, previous is its own start', () => {
    const inside = view({ b: shown(12, 30, 34) })

    expect(targetOf(STOPS, inside, 'previous')).toEqual({
      kind: 'stop',
      index: 1,
    })
    expect(targetOf(STOPS, inside, 'next')).toEqual({ kind: 'stop', index: 2 })
  })

  test('a response that starts lower on the screen is the next one', () => {
    const startsBelow = view({ c: shown(0, 9, 34) })

    expect(targetOf(STOPS, startsBelow, 'next')).toEqual({
      kind: 'stop',
      index: 2,
    })
    expect(targetOf(STOPS, startsBelow, 'previous')).toEqual({
      kind: 'stop',
      index: 1,
    })
  })

  test('with two responses on screen the upper one decides', () => {
    const two = view({ b: shown(4, 9, 10), c: shown(0, 3, 20) })

    expect(targetOf(STOPS, two, 'previous')).toEqual({
      kind: 'stop',
      index: 1,
    })
    expect(targetOf(STOPS, two, 'next')).toEqual({ kind: 'stop', index: 2 })
  })

  test('a short response that a jump left whole on screen still counts', () => {
    const one = shown(0, 1, 2, NOW - 9_000)
    const two = shown(0, 1, 2, NOW - 9_000)
    const scrolledOn = view({
      a: gone(sightingAtTop(one, NOW - 5_000)),
      b: two,
      c: shown(0, 12, 34),
    })

    expect(targetOf(STOPS, scrolledOn, 'previous')).toEqual({
      kind: 'stop',
      index: 0,
    })
    expect(targetOf(STOPS, scrolledOn, 'next')).toEqual({
      kind: 'stop',
      index: 1,
    })
  })

  test('a response that scrolled off the top is the previous one', () => {
    const below = view({ b: gone(shown(20, 33, 34)) })

    expect(targetOf(STOPS, below, 'previous')).toEqual({
      kind: 'stop',
      index: 1,
    })
    expect(targetOf(STOPS, below, 'next')).toEqual({ kind: 'stop', index: 2 })
  })

  test('a response that scrolled off the bottom is the next one', () => {
    const above = view({ c: gone(shown(0, 4, 34)) })

    expect(targetOf(STOPS, above, 'previous')).toEqual({
      kind: 'stop',
      index: 1,
    })
    expect(targetOf(STOPS, above, 'next')).toEqual({ kind: 'stop', index: 2 })
  })

  test('an old report loses to the newest scroll', () => {
    const moved = view({
      a: shown(0, 33, 34, NOW - 60_000),
      d: shown(8, 33, 34),
    })

    expect(targetOf(STOPS, moved, 'previous')).toEqual({
      kind: 'stop',
      index: 3,
    })
  })

  test('before the first response there is no previous one', () => {
    const atFirst = view(
      { a: sightingAtTop(undefined, NOW) },
      { jumped: { id: 'a', at: NOW } },
    )

    expect(targetOf(STOPS, atFirst, 'previous')).toEqual({ kind: 'none' })
  })

  test('after the last response, next is the bottom', () => {
    const atLast = view(
      { d: sightingAtTop(undefined, NOW) },
      { jumped: { id: 'd', at: NOW } },
    )

    expect(targetOf(STOPS, atLast, 'next')).toEqual({ kind: 'bottom' })
  })

  test('a conversation with no response has nowhere to go', () => {
    expect(targetOf([], view({}), 'previous')).toEqual({ kind: 'none' })
    expect(targetOf([], view({}), 'next')).toEqual({ kind: 'bottom' })
  })

  test('with nothing known, previous is the newest response', () => {
    expect(targetOf(STOPS, view({}), 'previous')).toEqual({
      kind: 'stop',
      index: 3,
    })
  })
})
