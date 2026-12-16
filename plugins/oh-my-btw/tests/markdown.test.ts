import { describe, expect, test } from 'claude-code/testing'

import type { Line } from '../hooks/markdown'
import { cellsOf, linesOf } from '../hooks/markdown'

const TABLE = [
  '| Step | Who | What happens |',
  '|---|---|---|',
  '| 1 | A stranger | sends 20 sign-ins for dana@example.com; each gets 401 |',
  '| 2 | Dana | is locked out for an hour |',
].join('\n')

function plain(lines: readonly Line[]): readonly string[] {
  return lines.map(line => line.map(span => span.text).join(''))
}

function widest(lines: readonly Line[]): number {
  return Math.max(0, ...plain(lines).map(line => cellsOf(line)))
}

describe('tables', () => {
  test('at 80 columns every column keeps its natural width', () => {
    expect(plain(linesOf(TABLE, 80))).toEqual([
      '┌──────┬────────────┬───────────────────────────────────────────────────────┐',
      '│ Step │ Who        │ What happens                                          │',
      '├──────┼────────────┼───────────────────────────────────────────────────────┤',
      '│ 1    │ A stranger │ sends 20 sign-ins for dana@example.com; each gets 401 │',
      '│ 2    │ Dana       │ is locked out for an hour                             │',
      '└──────┴────────────┴───────────────────────────────────────────────────────┘',
    ])
  })

  test('at 58 columns the widest column shrinks and wraps, with a rule between tall rows', () => {
    expect(plain(linesOf(TABLE, 58))).toEqual([
      '┌──────┬────────────┬────────────────────────────────────┐',
      '│ Step │ Who        │ What happens                       │',
      '├──────┼────────────┼────────────────────────────────────┤',
      '│ 1    │ A stranger │ sends 20 sign-ins for              │',
      '│      │            │ dana@example.com; each gets 401    │',
      '├──────┼────────────┼────────────────────────────────────┤',
      '│ 2    │ Dana       │ is locked out for an hour          │',
      '└──────┴────────────┴────────────────────────────────────┘',
    ])
  })

  test('at 40 columns a column shrinks no further than its longest word', () => {
    expect(plain(linesOf(TABLE, 40))).toEqual([
      '┌──────┬───────────┬───────────────────┐',
      '│ Step │ Who       │ What happens      │',
      '├──────┼───────────┼───────────────────┤',
      '│ 1    │ A         │ sends 20 sign-ins │',
      '│      │ stranger  │ for               │',
      '│      │           │ dana@example.com; │',
      '│      │           │ each gets 401     │',
      '├──────┼───────────┼───────────────────┤',
      '│ 2    │ Dana      │ is locked out for │',
      '│      │           │ an hour           │',
      '└──────┴───────────┴───────────────────┘',
    ])
  })

  test('a short column keeps its width and the rest share the room by how much they hold', () => {
    const lines = linesOf(
      [
        '| Step | Who | What happens |',
        '|---|---|---|',
        "| 1 | Attacker | The attacker gets Dana's username and types a wrong password on the login page. |",
        '| 2 | Attacker, then the system | The attacker repeats the wrong guesses until the count reaches the lockout threshold. |',
      ].join('\n'),
      53,
    )

    expect(plain(lines).slice(0, 2)).toEqual([
      '┌──────┬───────────┬────────────────────────────────┐',
      '│ Step │ Who       │ What happens                   │',
    ])
  })

  test('a table never draws wider than its width', () => {
    for (let width = 10; width <= 100; width += 1) {
      expect(widest(linesOf(TABLE, width))).toBeLessThanOrEqual(width)
    }
  })

  test('too narrow for its columns, a table becomes a list of rows', () => {
    expect(plain(linesOf(TABLE, 24)).slice(0, 4)).toEqual([
      '• Step: 1',
      '  Who: A stranger',
      '  What happens: sends 20',
      '  sign-ins for',
    ])
  })

  test('cells keep their alignment and inline styles, and the header is bold', () => {
    const [, header, , row] = linesOf(
      '| Name | Count |\n|:--|--:|\n| `a` | 3 |',
      30,
    )

    expect(header?.find(span => span.text === 'Name')?.bold).toBe(true)
    expect(plain(row === undefined ? [] : [row])).toEqual(['│ a    │     3 │'])
    expect(row?.find(span => span.text === 'a')?.tone).toBe('code')
  })
})

describe('code', () => {
  test('a fence draws with a dim gutter, and a long line wraps under it', () => {
    const lines = linesOf('```ts\nconst a = 1\n\tif (x) { run() }\n```', 14)

    expect(plain(lines)).toEqual([
      ' │ const a = 1',
      ' │   if (x) { ',
      ' │ run() }',
    ])
    expect(lines[0]?.[0]).toEqual({ text: ' │ ', dim: true })
  })

  test('a fence that has not closed yet still draws as code', () => {
    expect(plain(linesOf('Look:\n\n```\nnpm test', 30))).toEqual([
      'Look:',
      '',
      ' │ npm test',
    ])
  })
})

describe('text', () => {
  test('inline styles become spans', () => {
    expect(
      linesOf('A **bold** and *soft* `code` [link](https://x.y) end', 80),
    ).toEqual([
      [
        { text: 'A ' },
        { text: 'bold', bold: true },
        { text: ' and ' },
        { text: 'soft', italic: true },
        { text: ' ' },
        { text: 'code', tone: 'code' },
        { text: ' ' },
        { text: 'link', tone: 'link', underline: true },
        { text: ' end' },
      ],
    ])
  })

  test('snake_case words and lone stars stay as written', () => {
    expect(plain(linesOf('run my_long_name with 2 * 3 * 4', 80))).toEqual([
      'run my_long_name with 2 * 3 * 4',
    ])
  })

  test('paragraphs wrap at words and join their lines; blocks have a blank line between', () => {
    expect(
      plain(linesOf('# Title\nOne two three\nfour five six seven', 12)),
    ).toEqual(['Title', '', 'One two', 'three four', 'five six', 'seven'])
  })

  test('list items hang under their marker and nest by indent', () => {
    expect(
      plain(linesOf('- one two three four\n  - inner\n1. first', 14)),
    ).toEqual(['• one two', '  three four', '  • inner', '1. first'])
  })

  test('a quote draws with a bar', () => {
    expect(plain(linesOf('> said it once\n> and again', 40))).toEqual([
      '│ said it once and again',
    ])
  })

  test('wide characters count as two cells', () => {
    expect(cellsOf('日本')).toBe(4)
    expect(widest(linesOf('日本語 日本語 日本語', 8))).toBeLessThanOrEqual(8)
  })
})
