import { describe, expect, test } from 'claude-code/testing'

import { quoteFor } from '../hooks/format'

const EMPTY_BOX = { text: '', cursor: 0 }
const COLUMNS = 80

describe('quoteFor', () => {
  test('quotes one line and leaves a blank line after it', () => {
    expect(quoteFor('Use a lock file.', EMPTY_BOX, COLUMNS)).toBe(
      '> Use a lock file.\n\n',
    )
  })

  test('quotes every line of a selection', () => {
    expect(quoteFor('First step\nSecond step', EMPTY_BOX, COLUMNS)).toBe(
      '> First step\n> Second step\n\n',
    )
  })

  test('keeps a blank line inside as a bare quote mark', () => {
    expect(quoteFor('Para one\n\nPara two', EMPTY_BOX, COLUMNS)).toBe(
      '> Para one\n>\n> Para two\n\n',
    )
  })

  test('drops blank lines at both ends and spaces at line ends', () => {
    expect(quoteFor('\n  \nKeep this   \n\n', EMPTY_BOX, COLUMNS)).toBe(
      '> Keep this\n\n',
    )
  })

  test('keeps the indent at the start of a line', () => {
    expect(quoteFor('  indented code', EMPTY_BOX, COLUMNS)).toBe(
      '>   indented code\n\n',
    )
  })

  test('starts a new line when the cursor is in the middle of one', () => {
    expect(quoteFor('quoted', { text: 'abc', cursor: 1 }, COLUMNS)).toBe(
      '\n> quoted\n\n',
    )
  })

  test('starts on the same line when the cursor is at a line start', () => {
    expect(quoteFor('quoted', { text: 'abc\ndef', cursor: 4 }, COLUMNS)).toBe(
      '> quoted\n\n',
    )
  })

  test('gives nothing for a selection of only spaces and line ends', () => {
    expect(quoteFor(' \n\t\n ', EMPTY_BOX, COLUMNS)).toBe('')
  })

  test('turns CRLF line ends into plain line ends', () => {
    expect(quoteFor('one\r\ntwo\r\n', EMPTY_BOX, COLUMNS)).toBe(
      '> one\n> two\n\n',
    )
  })

  test('drops the frame drawn around an answer', () => {
    const selected = [
      '• DELTA one        │',
      '│ • ECHO two       │',
      '│ • FOXTROT three',
    ].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, 20)).toBe(
      '> • DELTA one\n> • ECHO two\n> • FOXTROT three\n\n',
    )
  })

  test('keeps a table inside the frame whole', () => {
    const selected = [
      '│ Name    │ Code │    │',
      '│ ╞═════════╪══════╡    │',
      '│ │ alpha   │ 1    │    │',
      '│ │ bravo   │ 2    │',
    ].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, 25)).toBe(
      [
        '> │ Name    │ Code │',
        '> ╞═════════╪══════╡',
        '> │ alpha   │ 1    │',
        '> │ bravo   │ 2    │',
        '',
        '',
      ].join('\n'),
    )
  })

  test('drops the frame from rows selected edge to edge', () => {
    const selected = [
      '│ first line      │',
      '│                 │',
      '│ second line     │',
    ].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, 19)).toBe(
      '> first line\n>\n> second line\n\n',
    )
  })

  test("drops the frame's top and bottom edges", () => {
    const selected = [
      '────────╮',
      '│ inside one  │',
      '│ inside two  │',
      '╰─────────────╯',
    ].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, 15)).toBe(
      '> inside one\n> inside two\n\n',
    )
  })

  test('keeps the borders of a table with no frame', () => {
    const selected = [
      '│  Name   │ Code │',
      '├─────────┼──────┤',
      '│ alpha   │ 1    │',
    ].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, COLUMNS)).toBe(
      '> │  Name   │ Code │\n> ├─────────┼──────┤\n> │ alpha   │ 1    │\n\n',
    )
  })

  test('keeps a lone line as it was selected', () => {
    expect(quoteFor('│ a │ b │', EMPTY_BOX, COLUMNS)).toBe('> │ a │ b │\n\n')
  })

  test('drops the frame from one row selected edge to edge', () => {
    const row = '│ Shall I merge it?          │'
    expect(quoteFor(row, EMPTY_BOX, row.length)).toBe('> Shall I merge it?\n\n')
  })

  test('drops the frame from a wrapped line dragged from the left edge', () => {
    const selected = '│ • DELTA one wraps and then ECHO two ends mid-ro'
    expect(quoteFor(selected, EMPTY_BOX, 20)).toBe(
      '> • DELTA one wraps and then ECHO two ends mid-ro\n\n',
    )
  })

  test('drops the frame from a wrapped line dragged to the right edge', () => {
    const selected = 'one wraps and then ECHO two ends here.          │'
    expect(quoteFor(selected, EMPTY_BOX, 20)).toBe(
      '> one wraps and then ECHO two ends here.\n\n',
    )
  })

  test('drops the frame from wrapped lines dragged from the left edge', () => {
    const selected = [
      '│ • DELTA one wraps and then ECHO two ends here.     │',
      '│ • FOXTROT thr',
    ].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, 20)).toBe(
      '> • DELTA one wraps and then ECHO two ends here.\n> • FOXTROT thr\n\n',
    )
  })

  test('keeps a one-row table that is not full width', () => {
    expect(quoteFor('│ a │ b │', EMPTY_BOX, 20)).toBe('> │ a │ b │\n\n')
  })

  test('keeps a lone line of a tree drawing whole', () => {
    expect(quoteFor('│   └── format.ts', EMPTY_BOX, 20)).toBe(
      '> │   └── format.ts\n\n',
    )
  })

  test('drops the frame when the drag ends on its bottom edge', () => {
    const selected = ['FOXTROT three   │', '╰─────────────╯'].join('\n')
    expect(quoteFor(selected, EMPTY_BOX, 15)).toBe('> FOXTROT three\n\n')
  })
})
