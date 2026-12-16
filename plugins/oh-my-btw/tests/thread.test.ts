import { describe, expect, test } from 'claude-code/testing'

import type { Chat, Row } from '../types'
import {
  aboutOf,
  copyRowOf,
  emptyChat,
  failureOf,
  freshChat,
  handBackAboutOf,
  handBackOf,
  lastAnswerOf,
  questionTextOf,
  sideTurnsOf,
  summaryHandBackOf,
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

describe('the prompt for the main chat', () => {
  const ROWS: readonly Row[] = [
    { kind: 'you', text: 'Why?' },
    { kind: 'answer', text: 'It means\n\nno change.' },
    { kind: 'you', text: 'Show me.' },
    { kind: 'answer', text: 'Reading it.' },
    { kind: 'tool', id: 't1', label: 'Read notes.txt', state: 'done' },
    { kind: 'answer', text: 'Line 3 says so.' },
    { kind: 'note', text: 'Stopped.' },
    { kind: 'you', text: 'And then?' },
    { kind: 'note', text: 'The model sent no answer.' },
  ]
  const TEXT_ABOUT = { kind: 'text', text: 'It runs twice.' } as const

  test('a turn is a question and every answer after it, tools and notes left out', () => {
    expect(sideTurnsOf(ROWS)).toEqual([
      { question: 'Why?', answer: 'It means\n\nno change.' },
      { question: 'Show me.', answer: 'Reading it.\n\nLine 3 says so.' },
    ])
  })

  test('Thread quotes the text and every answered turn', () => {
    expect(handBackOf('thread', TEXT_ABOUT, sideTurnsOf(ROWS))).toBe(
      [
        'Here is a side chat I had about part of this conversation:',
        '',
        '> **About:**',
        '> > It runs twice.',
        '>',
        '> **I asked:** Why?',
        '>',
        '> **Side agent:** It means',
        '>',
        '> no change.',
        '>',
        '> **I asked:** Show me.',
        '>',
        '> **Side agent:** Reading it.',
        '>',
        '> Line 3 says so.',
        '',
        '',
      ].join('\n'),
    )
  })

  test('Last Q&A sends only the last answered turn', () => {
    expect(handBackOf('last', { kind: 'none' }, sideTurnsOf(ROWS))).toBe(
      [
        'Here is a side chat I had about part of this conversation:',
        '',
        '> **I asked:** Show me.',
        '>',
        '> **Side agent:** Reading it.',
        '>',
        '> Line 3 says so.',
        '',
        '',
      ].join('\n'),
    )
  })

  test('a quote of the last answer is named, not copied', () => {
    expect(handBackAboutOf('  ', 'Done.')).toEqual({ kind: 'none' })
    expect(handBackAboutOf('Done.', ' Done.\n')).toEqual({
      kind: 'last answer',
    })
    expect(handBackAboutOf('Done.', undefined)).toEqual({
      kind: 'text',
      text: 'Done.',
    })
    expect(
      handBackOf('last', { kind: 'last answer' }, [
        { question: 'Why?', answer: 'So.' },
      ]),
    ).toContain('> **About:** your last answer.\n>\n> **I asked:** Why?')
  })

  test('an empty line in the quote stays inside both quotes', () => {
    expect(
      handBackOf('last', { kind: 'text', text: 'one\n\ntwo' }, []),
    ).toContain('> **About:**\n> > one\n> >\n> > two\n\n')
  })

  test('Summary wraps the summary under its own lead line', () => {
    expect(
      summaryHandBackOf(TEXT_ABOUT, '- You asked why.\n- Still open: tests.'),
    ).toBe(
      [
        'Here is a summary of a side chat I had about part of this conversation:',
        '',
        '> **About:**',
        '> > It runs twice.',
        '>',
        '> - You asked why.',
        '> - Still open: tests.',
        '',
        '',
      ].join('\n'),
    )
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
