import { describe, expect, test } from 'claude-code/testing'

import type { Chat, Row } from '../types'
import {
  aboutOf,
  blockQuoteOf,
  copyRowOf,
  emptyChat,
  failureOf,
  freshChat,
  lastAnswerOf,
  lastSideAnswerOf,
  questionTextOf,
  textOf,
  toolLabelOf,
  toolResultOf,
  toolUsesOf,
  withToolState,
  withUserText,
} from '../hooks/thread'

const USAGE = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

const QUOTED: Chat = { ...emptyChat(0), quote: 'The script is idempotent.' }

describe('the quote', () => {
  test("Claude's last answer is the last assistant text, skipping tool rows", () => {
    expect(
      lastAnswerOf([
        { role: 'user', text: 'Fix it' },
        { role: 'assistant', text: 'Fixed in login.ts.' },
        { role: 'assistant', text: '' },
        { role: 'user', text: '' },
      ]),
    ).toBe('Fixed in login.ts.')
    expect(lastAnswerOf([{ role: 'user', text: 'Hello' }])).toBeUndefined()
  })

  test('the quote line shows two lines at most, cut to the pane', () => {
    expect(aboutOf('one\ntwo', 40)).toBe('"one / two"')
    expect(aboutOf('one\ntwo\nthree', 40)).toBe('"one / two…"')
    expect(aboutOf('x'.repeat(50), 30)).toBe(`"${'x'.repeat(26)}…"`)
    expect(aboutOf('', 40)).toBe('Nothing quoted. Ask anything.')
  })
})

describe('the messages sent', () => {
  test('the first question in whole conversation mode is framed, with the quote', () => {
    const text = questionTextOf(QUOTED, 'whole', 'What does it mean?')

    expect(text.startsWith('This is a side chat.')).toBe(true)
    expect(text).toContain(
      '<quoted_text>\nThe script is idempotent.\n</quoted_text>\n\nWhat does it mean?',
    )
  })

  test('from scratch the first question holds only the quote and the question', () => {
    expect(questionTextOf(QUOTED, 'scratch', 'What does it mean?')).toBe(
      '<quoted_text>\nThe script is idempotent.\n</quoted_text>\n\nWhat does it mean?',
    )
  })

  test('a follow-up holds the question alone, or a quote picked since', () => {
    const asked: Chat = {
      ...QUOTED,
      toldQuote: QUOTED.quote,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
    }

    expect(questionTextOf(asked, 'whole', 'And then?')).toBe('And then?')
    expect(
      questionTextOf({ ...asked, quote: 'port=8080' }, 'whole', 'And this?'),
    ).toBe('<quoted_text>\nport=8080\n</quoted_text>\n\nAnd this?')
  })

  test('text after a user message joins it, so roles keep taking turns', () => {
    const results = withUserText(
      [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1' }] }],
      'Tools on: Read.',
    )

    expect(results).toEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1' },
          { type: 'text', text: 'Tools on: Read.' },
        ],
      },
    ])
    expect(
      withUserText(
        [{ role: 'assistant', content: [{ type: 'text', text: 'a' }] }],
        'q',
      ).at(-1),
    ).toEqual({ role: 'user', content: [{ type: 'text', text: 'q' }] })
  })
})

describe('replies', () => {
  test('tool calls and text are read from the reply blocks', () => {
    const reply = [
      { type: 'thinking', thinking: '…', signature: 's' },
      { type: 'text', text: 'Let me look. ' },
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a' } },
      { type: 'tool_use', id: 't2', name: 'Bash', input: 'not an object' },
    ]

    expect(textOf(reply)).toBe('Let me look.')
    expect(toolUsesOf(reply)).toEqual([
      { id: 't1', name: 'Read', input: { file_path: '/a' } },
    ])
  })

  test('a result never goes out empty, and an error is marked', () => {
    expect(toolResultOf('t1', '', false)).toEqual({
      type: 'tool_result',
      tool_use_id: 't1',
      content: '(no output)',
    })
    expect(toolResultOf('t1', 'denied', true)).toEqual({
      type: 'tool_result',
      tool_use_id: 't1',
      content: 'denied',
      is_error: true,
    })
  })

  test('a tool row names the call by its first useful field, on one line', () => {
    expect(toolLabelOf('Read', { file_path: '/src/a.ts' })).toBe(
      'Read /src/a.ts',
    )
    expect(
      toolLabelOf('Bash', { command: 'ls', description: 'List files' }),
    ).toBe('Bash List files')
    expect(toolLabelOf('WebSearch', { query: 'idempotent\nput' })).toBe(
      'WebSearch idempotent',
    )
    expect(
      toolLabelOf('mcp__bun-docs__list_bun_pages', { path: '/docs/runtime' }),
    ).toBe('mcp__bun-docs__list_bun_pages /docs/runtime')
    expect(toolLabelOf('Bash', { command: 'x'.repeat(2000) })).toHaveLength(
      1000,
    )
  })

  test("a tool row's state changes by its call's id", () => {
    const rows: readonly Row[] = [
      { kind: 'tool', id: 't1', label: 'Read /a', state: 'runs' },
      { kind: 'tool', id: 't2', label: 'Read /b', state: 'runs' },
    ]

    expect(
      withToolState(rows, 't2', 'done').map(
        row => row.kind === 'tool' && row.state,
      ),
    ).toEqual(['runs', 'done'])
  })

  test('failures read as one short line', () => {
    expect(
      failureOf({
        isAnswered: false,
        reason: 'api-error',
        status: 529,
        error: 'overloaded',
        usage: USAGE,
      }),
    ).toBe('The model call failed (API error 529, overloaded).')
    expect(
      failureOf({ isAnswered: false, reason: 'aborted', usage: USAGE }),
    ).toBe('Stopped.')
    expect(
      failureOf({ isAnswered: false, reason: 'empty-reply', usage: USAGE }),
    ).toBe('The model sent no answer.')
  })
})

describe('the thread', () => {
  test('the last side answer is the newest answer row', () => {
    expect(
      lastSideAnswerOf([
        { kind: 'answer', text: 'first' },
        { kind: 'you', text: 'more?' },
        { kind: 'answer', text: 'second' },
        { kind: 'note', text: 'Stopped.' },
      ]),
    ).toBe('second')
    expect(lastSideAnswerOf([{ kind: 'you', text: 'q' }])).toBeUndefined()
  })

  test('the hand-back quotes each line and leaves a blank line to type on', () => {
    expect(blockQuoteOf('It means\n\nno change.\n')).toBe(
      '> It means\n>\n> no change.\n\n',
    )
  })

  test('New keeps the quote and the server list, and nothing of the thread', () => {
    const used: Chat = {
      ...QUOTED,
      thread: 3,
      servers: ['bun-docs'],
      serversOn: ['bun-docs'],
      setup: {
        mode: 'scratch',
        groups: { files: true, web: true, shell: true, edit: true },
      },
      rows: [{ kind: 'you', text: 'q' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
    }

    expect(freshChat(used)).toEqual({
      ...emptyChat(4),
      servers: ['bun-docs'],
      quote: QUOTED.quote,
    })
  })
})

describe('a copy request from the thread view', () => {
  test('names a row by its index, and anything else is ignored', () => {
    expect(copyRowOf({ copy: 3 })).toBe(3)
    expect(copyRowOf({ copy: -1 })).toBeUndefined()
    expect(copyRowOf({ copy: 1.5 })).toBeUndefined()
    expect(copyRowOf({ copy: '3' })).toBeUndefined()
    expect(copyRowOf([3])).toBeUndefined()
    expect(copyRowOf(null)).toBeUndefined()
  })
})
