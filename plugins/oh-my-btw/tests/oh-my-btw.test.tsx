import type {
  AgentCallArgs,
  CommandSpec,
  ModelCompleteInput,
  ModelCompleteResult,
  On,
  PaneOpenArgs,
} from 'claude-code'
import type { Engine, Mounted } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

import type { Block, Message } from '../types'

type Reply = readonly Block[]

interface Stage {
  readonly replies?: readonly Reply[]
  readonly selection?: string
  readonly turns?: number
  readonly box?: string
  readonly isToolHeld?: boolean
  readonly isSummaryHeld?: boolean
  readonly typedAfter?: { readonly requests: number; readonly text: string }
}

interface World {
  readonly requests: ModelCompleteInput[]
  readonly calls: AgentCallArgs[]
  readonly toasts: string[]
  readonly copies: string[]
  readonly fills: string[]
  readonly opened: PaneOpenArgs[]
  readonly logs: string[]
  readonly arrived: Promise<void>
}

const USAGE = {
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}
const TYPED = {
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 200 },
} as const
const SESSION_TOOLS = [
  'Agent',
  'Bash',
  'Edit',
  'Read',
  'ToolSearch',
  'WebSearch',
  'mcp__bun-docs__search_bun',
]
const LAST_ANSWER = 'The deploy script is idempotent.'
const SELECTED = 'running it twice'

function saying(text: string): Reply {
  return [{ type: 'text', text }]
}

function calling(
  id: string,
  name: string,
  input: Readonly<Record<string, unknown>>,
): Reply {
  return [{ type: 'tool_use', id, name, input }]
}

function resultOf(reply: Reply): ModelCompleteResult {
  const text = reply
    .flatMap(block =>
      block.type === 'text' && typeof block['text'] === 'string'
        ? [block['text']]
        : [],
    )
    .join('')
  return {
    isAnswered: true,
    text,
    content: reply.map(block => ({ ...block })),
    usage: USAGE,
  }
}

function toolAnswerOf(tool: string): {
  readonly result: unknown
  readonly text: string
} {
  return tool === 'ToolSearch'
    ? {
        result: {
          matches: ['WebSearch', 'mcp__gmail__send'],
          query: 'web',
          total_deferred_tools: 2,
        },
        text: '',
      }
    : { result: { ok: true }, text: `ran ${tool}` }
}

function engine(on: On, stage: Stage = {}): World {
  let arrive = (): void => undefined
  const world: World = {
    requests: [],
    calls: [],
    toasts: [],
    copies: [],
    fills: [],
    opened: [],
    logs: [],
    arrived: new Promise<void>(resolve => {
      arrive = resolve
    }),
  }
  const replies = stage.replies ?? [saying('It means nothing changes.')]
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('session.turns', () => ({ value: stage.turns ?? 1 }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'Explain notes.txt', toolUses: [] },
      { role: 'assistant', text: LAST_ANSWER, toolUses: [] },
      { role: 'assistant', text: '', toolUses: [] },
    ],
  }))
  on('ui.selection', () => ({
    value:
      stage.selection === undefined ? undefined : { text: stage.selection },
  }))
  on('tool.list', () => ({
    value: SESSION_TOOLS.map(name => ({
      name,
      description: name === 'WebSearch' ? 'Searches the web.' : name,
      mcp: name.startsWith('mcp__'),
    })),
  }))
  on('ui.open', (_$, e) => {
    world.opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.copy', (_$, e) => {
    world.copies.push(e.text)
    return { value: { isCopied: true } }
  })
  on('ui.log', (_$, e) => {
    world.logs.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', (_$, e) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  on('model.complete', async (_$, e, next) => {
    const reply =
      replies[Math.min(world.requests.length, replies.length - 1)] ?? []
    world.requests.push(e)
    if (stage.isSummaryHeld === true && world.requests.length > 1) {
      arrive()
      await new Promise<void>(resolve => {
        next.signal.addEventListener('abort', () => {
          resolve()
        })
      })
      return {
        value: { isAnswered: false, reason: 'aborted', usage: USAGE } as const,
      }
    }
    return { value: resultOf(reply) }
  })
  on('agent.call', async (_$, e, next) => {
    world.calls.push(e)
    if (stage.isToolHeld === true) {
      arrive()
      await new Promise<void>(resolve => {
        next.signal.addEventListener('abort', () => {
          resolve()
        })
      })
      return { value: { deny: 'The call was cut.' } }
    }
    return { value: toolAnswerOf(e.tool) }
  })
  on('prompt.read', () => ({
    value: {
      text:
        stage.typedAfter !== undefined &&
        world.requests.length >= stage.typedAfter.requests
          ? stage.typedAfter.text
          : (stage.box ?? ''),
      cursor: 0,
    },
  }))
  on('prompt.fill', (_$, e) => {
    world.fills.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  return world
}

async function start($: Engine): Promise<void> {
  await $.session.start({
    cwd: '/work',
    surface: 'terminal',
    isInteractive: true,
  })
}

const PANE_PROPS = {
  title: 'oh my btw',
  isFocused: true,
  bodyColumns: 58,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const
const THREAD = { in: 'thread', columns: 58, rows: 24 } as const
const WHEEL = {
  component: 'Pane',
  requestId: 'oh-my-btw',
  offset: 0,
  bodyRows: 30,
  contentRows: 30,
  origin: { kind: 'person' },
} as const
const TABLE = [
  '| Step | Who | What happens |',
  '|---|---|---|',
  '| 1 | A stranger | sends 20 sign-ins for dana@example.com; each gets 401 |',
].join('\n')

async function pane(
  $: Engine,
  surface: 'terminal' | 'desktop' = 'terminal',
): Promise<Mounted<'terminal' | 'desktop', 'Pane'>> {
  const ui = await $.ui.mount({
    plugin: 'oh-my-btw',
    surface,
    component: 'Pane',
    requestId: 'oh-my-btw',
    props: PANE_PROPS,
  })
  await ui.resize(THREAD)
  return ui
}

async function opened(
  $: Engine,
  surface: 'terminal' | 'desktop' = 'terminal',
): Promise<Mounted<'terminal' | 'desktop', 'Pane'>> {
  await start($)
  await $.command.run({ command: 'oh-my-btw', args: '', ...TYPED })
  return pane($, surface)
}

async function threadOf(
  find: Mounted<'terminal' | 'desktop', 'Pane'>['find'],
): Promise<readonly string[]> {
  const view = await find({ in: 'thread', type: 'Box' })
  return (view?.children ?? []).map(shownOf)
}

function shownOf(node: unknown): string {
  if (typeof node === 'string') {
    return node
  }
  if (
    typeof node === 'object' &&
    node !== null &&
    'children' in node &&
    Array.isArray(node.children)
  ) {
    return node.children.map(shownOf).join('')
  }
  return ''
}

function messagesOf(
  request: { readonly promptMessages?: readonly Message[] } | undefined,
): readonly Message[] {
  return request?.promptMessages ?? []
}

function textsOf(message: Message | undefined): string {
  return (message?.content ?? [])
    .flatMap(block =>
      typeof block['text'] === 'string' ? [block['text']] : [],
    )
    .join('\n')
}

function blocksOf(
  message: Message | undefined,
  type: string,
): readonly Block[] {
  return (message?.content ?? []).filter(block => block.type === type)
}

describe('/oh-my-btw', () => {
  test('is registered to run at once, also while Claude works', async ($, on) => {
    const specs: CommandSpec[] = []
    on('command.register', (_$, e) => {
      specs.push(e)
      return { value: { command: e.name } }
    })
    on('session.start', (_$, e) => ({ cwd: e.cwd }))
    on('session.turns', () => ({ value: 0 }))

    await start($)

    expect(
      specs.map(spec => [spec.name, spec.immediate, spec.argumentHint]),
    ).toEqual([['oh-my-btw', true, '[question]']])
  })

  test('answers with nothing, so no row reaches the chat, and opens the pane', async ($, on) => {
    const world = engine(on)
    await start($)

    const answer = await $.command.run({
      command: 'oh-my-btw',
      args: '',
      ...TYPED,
    })

    expect(answer).toEqual({})
    expect(world.opened).toEqual([
      { id: 'oh-my-btw', title: 'oh my btw', focus: true, columns: 60 },
    ])
  })

  test("quotes the selection, else Claude's last answer", async ($, on) => {
    engine(on, { selection: SELECTED })
    const selected = await opened($)
    const quote = await selected.find({ type: 'Text', text: /^▎ "/ })

    expect(quote?.text).toBe(`▎ "${SELECTED}"`)
    await selected.unmount()
  })

  test("with nothing selected the quote is Claude's last answer", async ($, on) => {
    engine(on)
    const ui = await opened($)
    const quote = await ui.find({ type: 'Text', text: /^▎ "/ })
    const summary = await ui.find({ type: 'Text', text: /^▎ whole/ })

    expect(quote?.text).toBe(`▎ "${LAST_ANSWER}"`)
    expect(summary?.text).toBe('▎ whole chat · files web shell')
    await ui.unmount()
  })
})

describe('whole conversation', () => {
  test('continues the main chat: from {}, framed, quoted, with the tools that are on', async ($, on) => {
    const world = engine(on, { selection: SELECTED })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why does it matter?' })

    const [request] = world.requests
    const [first] = messagesOf(request)
    expect(request?.from).toEqual({})
    expect(request?.tools ?? []).toEqual([])
    expect(messagesOf(request)).toHaveLength(1)
    expect(textsOf(first)).toContain('This is a side chat.')
    expect(textsOf(first)).toContain(
      `<quoted_text>\n${SELECTED}\n</quoted_text>\n\nWhy does it matter?`,
    )
    expect(textsOf(first)).toContain(
      'Tools on in this side chat: Bash, Read, WebSearch.',
    )
    expect((await threadOf(ui.find)).slice(0, 3)).toEqual([
      '› Why does it matter?',
      ' ',
      'It means nothing changes.',
    ])
    await ui.unmount()
  })

  test('waits for a finished reply in the main chat, then works', async ($, on) => {
    const world = engine(on, { turns: 0 })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Too early?' })
    const early = world.requests.length
    await $.turn.complete({
      answer: 'done',
      durationMs: 1,
      isAborted: false,
      turnId: 'turn',
      reason: 'answer',
    })
    await ui.input({ key: 'ask', text: 'Now?' })

    expect(early).toBe(0)
    expect((await threadOf(ui.find)).join(' ')).toContain(
      'Switch to From scratch',
    )
    expect(world.requests).toHaveLength(1)
    await ui.unmount()
  })

  test('a follow-up carries the earlier turns', async ($, on) => {
    const world = engine(on, {
      replies: [saying('First answer.'), saying('Second answer.')],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'First?' })
    await ui.input({ key: 'ask', text: 'Second?' })

    const sent = messagesOf(world.requests[1])
    expect(sent.map(message => message.role)).toEqual([
      'user',
      'assistant',
      'user',
    ])
    expect(textsOf(sent[1])).toBe('First answer.')
    expect(textsOf(sent[2])).toBe('Second?')
    await ui.unmount()
  })
})

describe('from scratch', () => {
  test(
    'sends no history: the session model, its own system prompt, and the tools that are on',
    { options: { mode: 'from scratch' } },
    async ($, on) => {
      const world = engine(on, { selection: SELECTED })
      const ui = await opened($)

      await ui.input({ key: 'ask', text: 'Why?' })

      const [request] = world.requests
      expect(request?.from).toBeUndefined()
      expect(request?.model).toBe('claude-opus-5-5')
      expect(request?.system).toContain('Working directory: /work')
      expect(request?.tools?.map(tool => tool.name)).toEqual([
        'Bash',
        'Read',
        'WebSearch',
      ])
      expect(textsOf(messagesOf(request)[0])).toBe(
        `<quoted_text>\n${SELECTED}\n</quoted_text>\n\nWhy?`,
      )
      await ui.unmount()
    },
  )

  test(
    'Edit switched on in /config is offered too',
    { options: { mode: 'from scratch', edit: true, web: false } },
    async ($, on) => {
      const world = engine(on)
      const ui = await opened($)

      await ui.input({ key: 'ask', text: 'Fix it?' })

      expect(world.requests[0]?.tools?.map(tool => tool.name)).toEqual([
        'Bash',
        'Edit',
        'Read',
      ])
      await ui.unmount()
    },
  )
})

describe('tools', () => {
  test('a call runs as the main chat would run it, and its result goes back', async ($, on) => {
    const world = engine(on, {
      replies: [
        calling('t1', 'Read', { file_path: '/work/notes.txt' }),
        saying('Port 8080.'),
      ],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Which port?' })

    expect(world.calls).toEqual([
      { tool: 'Read', input: { file_path: '/work/notes.txt' } },
    ])
    const sent = messagesOf(world.requests[1])
    expect(blocksOf(sent.at(-1), 'tool_result')).toEqual([
      { type: 'tool_result', tool_use_id: 't1', content: 'ran Read' },
    ])
    expect(await threadOf(ui.find)).toContain('✓ Read /work/notes.txt')
    await ui.unmount()
  })

  test('a tool that is off is refused without a call', async ($, on) => {
    const world = engine(on, {
      replies: [
        calling('t1', 'Edit', { file_path: '/work/a' }),
        saying('Edit is off.'),
      ],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Change it' })

    expect(world.calls).toEqual([])
    expect(
      blocksOf(messagesOf(world.requests[1]).at(-1), 'tool_result'),
    ).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 't1',
        content:
          'Edit is off in this side chat. Tools on: Bash, Read, WebSearch.',
        is_error: true,
      },
    ])
    expect(await threadOf(ui.find)).toContain('· Edit /work/a (refused)')
    await ui.unmount()
  })

  test('a tool outside every group is refused, Agent included', async ($, on) => {
    const world = engine(on, {
      replies: [calling('t1', 'Agent', { prompt: 'go on' }), saying('No.')],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Spawn one' })

    expect(world.calls).toEqual([])
    await ui.unmount()
  })

  test('ToolSearch tells what the matching tools that are on do', async ($, on) => {
    const world = engine(on, {
      replies: [
        calling('t1', 'ToolSearch', { query: 'web' }),
        saying('Found.'),
      ],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Search the web' })

    expect(world.calls.map(call => call.tool)).toEqual(['ToolSearch'])
    expect(
      blocksOf(messagesOf(world.requests[1]).at(-1), 'tool_result'),
    ).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 't1',
        content: [
          'Tools that matched and are on in this side chat:',
          '- WebSearch: Searches the web.',
          'This side chat cannot load their input schemas. Call one with the inputs its description names; a wrong input comes back as an error, which usually names the field.',
        ].join('\n'),
      },
    ])
    await ui.unmount()
  })

  test('an MCP server switched on in the pane lets its tools run', async ($, on) => {
    const world = engine(on, {
      replies: [
        calling('t1', 'mcp__bun-docs__search_bun', { query: 'serve' }),
        saying('Found.'),
      ],
    })
    const ui = await opened($)

    await ui.press({ key: 'tools' })
    await ui.press({ key: 'mcp-bun-docs' })
    await ui.input({ key: 'ask', text: 'How do I serve?' })

    expect(world.calls.map(call => call.tool)).toEqual([
      'mcp__bun-docs__search_bun',
    ])
    await ui.unmount()
  })

  test('a switch changed mid-thread is told to the next request', async ($, on) => {
    const world = engine(on, {
      replies: [saying('One.'), saying('Two.')],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'First?' })
    await ui.press({ key: 'tools' })
    await ui.press({ key: 'web' })
    await ui.input({ key: 'ask', text: 'Second?' })

    expect(textsOf(messagesOf(world.requests[1]).at(-1))).toBe(
      'Second?\nTools on in this side chat: Bash, Read. A call to any other tool is refused. For one whose inputs you do not know, ToolSearch tells what it does.',
    )
    await ui.unmount()
  })

  test('stops after 40 steps of tool calls', async ($, on) => {
    const world = engine(on, {
      replies: [calling('t1', 'Read', { file_path: '/work/a' })],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Loop' })

    expect(world.requests).toHaveLength(40)
    expect(world.calls).toHaveLength(40)
    expect(await threadOf(ui.find)).toContain(
      'Stopped after 40 steps. Ask a follow-up to go on.',
    )
    await ui.unmount()
  })
})

describe('the pane', () => {
  test('the mode switch locks once the thread has a question', async ($, on) => {
    const world = engine(on)
    const ui = await opened($)

    await ui.press({ key: 'mode' })
    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'mode' })

    expect(world.requests[0]?.from).toBeUndefined()
    expect((await ui.find({ type: 'Button', key: 'mode' }))?.text).toBe(
      'From scratch',
    )
    expect(world.toasts).toEqual([
      'The mode is set once you ask. Press New to change it.',
    ])
    await ui.unmount()
  })

  test('Stop cuts a running tool call, and the next question goes on', async ($, on) => {
    const world = engine(on, {
      replies: [calling('t1', 'Bash', { command: 'sleep 9' }), saying('Next.')],
      isToolHeld: true,
    })
    const ui = await opened($)

    const asking = ui.input({ key: 'ask', text: 'Wait' })
    await world.arrived
    await ui.press({ key: 'stop' })
    await asking

    expect(await threadOf(ui.find)).toContain('· Bash sleep 9 (stopped)')
    expect(await threadOf(ui.find)).toContain('Stopped.')
    expect(await ui.find({ type: 'Button', key: 'new' })).toBeDefined()
    await ui.unmount()
  })

  test('New empties the thread and unlocks the mode', async ($, on) => {
    const world = engine(on)
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'new' })
    await ui.press({ key: 'mode' })

    expect(await threadOf(ui.find)).not.toContain('It means nothing changes.')
    expect((await ui.find({ type: 'Button', key: 'mode' }))?.text).toBe(
      'From scratch',
    )
    expect(world.toasts).toEqual([])
    await ui.unmount()
  })

  test('/clear empties the thread', async ($, on) => {
    engine(on)
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await $.session.end({
      reason: 'clear',
      sessionId: 'old',
      resume: { id: 'old' },
    })

    expect(await threadOf(ui.find)).not.toContain('It means nothing changes.')
    await ui.unmount()
  })
})

describe('Chat in main session', () => {
  const LEAD = 'Here is a side chat I had about part of this conversation:'
  const SUMMARY = 'You asked why. It changes nothing.'
  const TWO_TURNS = [saying('It means\n\nno change.'), saying('Line 3.')]

  async function twoTurns(
    $: Engine,
  ): Promise<Mounted<'terminal' | 'desktop', 'Pane'>> {
    const ui = await opened($)
    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.input({ key: 'ask', text: 'Where?' })
    await ui.press({ key: 'hand-back' })
    return ui
  }

  test('To main opens the Send as row, and Thread fills the whole side chat', async ($, on) => {
    const world = engine(on, { replies: TWO_TURNS })
    const ui = await twoTurns($)

    expect(world.fills).toEqual([])
    await ui.press({ key: 'send-thread' })

    expect(world.fills).toEqual([
      [
        LEAD,
        '',
        '> **About:** your last answer.',
        '>',
        '> **I asked:** Why?',
        '>',
        '> **Side agent:** It means',
        '>',
        '> no change.',
        '>',
        '> **I asked:** Where?',
        '>',
        '> **Side agent:** Line 3.',
        '',
        '',
      ].join('\n'),
    ])
    expect(
      await ui.find({ type: 'Button', key: 'send-thread' }),
    ).toBeUndefined()
    await ui.unmount()
  })

  test('Last Q&A fills only the last question and its answer', async ($, on) => {
    const world = engine(on, { replies: TWO_TURNS, selection: SELECTED })
    const ui = await twoTurns($)

    await ui.press({ key: 'send-last' })

    expect(world.fills).toEqual([
      [
        LEAD,
        '',
        '> **About:**',
        `> > ${SELECTED}`,
        '>',
        '> **I asked:** Where?',
        '>',
        '> **Side agent:** Line 3.',
        '',
        '',
      ].join('\n'),
    ])
    await ui.unmount()
  })

  test('Summary in whole conversation asks from the main chat and fills the summary', async ($, on) => {
    const world = engine(on, { replies: [...TWO_TURNS, saying(SUMMARY)] })
    const ui = await twoTurns($)

    await ui.press({ key: 'send-summary' })

    const request = world.requests[2]
    expect(request?.from).toEqual({})
    expect(textsOf(messagesOf(request).at(-1))).toContain(
      'Write a short summary of this side chat',
    )
    expect(world.fills).toEqual([
      [
        'Here is a summary of a side chat I had about part of this conversation:',
        '',
        '> **About:** your last answer.',
        '>',
        `> ${SUMMARY}`,
        '',
        '',
      ].join('\n'),
    ])
    expect(world.requests).toHaveLength(3)
    await ui.unmount()
  })

  test(
    'Summary from scratch sends the side thread alone, with no tools',
    { options: { mode: 'from scratch' } },
    async ($, on) => {
      const world = engine(on, { replies: [...TWO_TURNS, saying(SUMMARY)] })
      const ui = await twoTurns($)

      await ui.press({ key: 'send-summary' })

      const request = world.requests[2]
      expect(request?.from).toBeUndefined()
      expect(request?.system).toContain('Working directory: /work')
      expect(request?.tools).toBeUndefined()
      expect(world.requests[1]?.tools?.length).toBeGreaterThan(0)
      expect(messagesOf(request)).toHaveLength(5)
      expect(world.fills.at(0)).toContain(`> ${SUMMARY}`)
      await ui.unmount()
    },
  )

  test('fills nothing when the box gets text while the summary runs', async ($, on) => {
    const world = engine(on, {
      replies: [...TWO_TURNS, saying(SUMMARY)],
      typedAfter: { requests: 3, text: 'my draft' },
    })
    const ui = await twoTurns($)

    await ui.press({ key: 'send-summary' })

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual([
      'Your prompt box has text in it. Send or clear it, then try again.',
    ])
    expect(await ui.find({ type: 'Button', key: 'send-summary' })).toBeDefined()
    await ui.unmount()
  })

  test('a failed summary says why and fills nothing', async ($, on) => {
    const world = engine(on, { replies: [...TWO_TURNS, []] })
    const ui = await twoTurns($)

    await ui.press({ key: 'send-summary' })

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual([
      'Could not summarize (The model sent no summary.)',
    ])
    await ui.unmount()
  })

  test('Cancel stops a running summary and closes the row', async ($, on) => {
    const world = engine(on, { replies: TWO_TURNS, isSummaryHeld: true })
    const ui = await opened($)
    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'hand-back' })

    const summarizing = ui.press({ key: 'send-summary' })
    await world.arrived
    expect(
      await ui.find({ type: 'Button', key: 'send-thread' }),
    ).toBeUndefined()
    await ui.press({ key: 'send-cancel' })
    await summarizing

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual([])
    expect(
      await ui.find({ type: 'Button', key: 'send-cancel' }),
    ).toBeUndefined()
    await ui.unmount()
  })

  test('New drops a running summary', async ($, on) => {
    const world = engine(on, { replies: TWO_TURNS, isSummaryHeld: true })
    const ui = await opened($)
    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'hand-back' })

    const summarizing = ui.press({ key: 'send-summary' })
    await world.arrived
    await ui.press({ key: 'new' })
    await summarizing

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual([])
    expect(
      await ui.find({ type: 'Button', key: 'send-cancel' }),
    ).toBeUndefined()
    await ui.unmount()
  })

  test('Cancel and a second To main close the row', async ($, on) => {
    const world = engine(on, { replies: TWO_TURNS })
    const ui = await twoTurns($)

    await ui.press({ key: 'send-cancel' })
    expect(
      await ui.find({ type: 'Button', key: 'send-thread' }),
    ).toBeUndefined()
    await ui.press({ key: 'hand-back' })
    await ui.press({ key: 'hand-back' })
    expect(
      await ui.find({ type: 'Button', key: 'send-thread' }),
    ).toBeUndefined()

    expect(world.fills).toEqual([])
    await ui.unmount()
  })

  test('leaves a prompt box that has text in it alone', async ($, on) => {
    const world = engine(on, { box: 'my draft' })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'hand-back' })
    await ui.press({ key: 'send-thread' })

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual([
      'Your prompt box has text in it. Send or clear it, then try again.',
    ])
    expect(await ui.find({ type: 'Button', key: 'send-thread' })).toBeDefined()
    await ui.unmount()
  })

  test('says so when there is no side answer yet, and opens no row', async ($, on) => {
    const world = engine(on)
    const ui = await opened($)

    await ui.press({ key: 'hand-back' })

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual(['No side answer to bring back yet.'])
    expect(
      await ui.find({ type: 'Button', key: 'send-thread' }),
    ).toBeUndefined()
    await ui.unmount()
  })
})

describe('the thread view', () => {
  test('a chat past the 100,000 characters a Client takes shows its newest turns, and copy still finds its answer', async ($, on) => {
    const long = (tag: string): string => `${tag} ${'word '.repeat(8000)}end.`
    const world = engine(on, {
      replies: [
        saying(long('One')),
        saying(long('Two')),
        saying(long('Three')),
      ],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'First?' })
    await ui.input({ key: 'ask', text: 'Second?' })
    await ui.input({ key: 'ask', text: 'Third?' })
    const atEnd = await threadOf(ui.find)
    await ui.press({ key: 'copy-5' })
    await $.ui.scroll({ ...WHEEL, by: -100_000 })
    const atStart = await threadOf(ui.find)

    expect(atEnd.join('\n')).toMatch(/word end\./)
    expect(world.copies).toEqual([long('Three')])
    expect(atStart[0]).toBe('The start of this chat is too long to show here.')
    expect(atStart.join('\n')).toContain('› Second?')
    expect(atStart.join('\n')).not.toContain('First?')
    await ui.unmount()
  })

  test('one answer past 100,000 characters shows its end, and copy takes all of it', async ($, on) => {
    const huge = `Start ${'word '.repeat(25000)}end.`
    const world = engine(on, { replies: [saying(huge)] })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'All?' })
    const atEnd = await threadOf(ui.find)
    await ui.press({ key: 'copy-1' })
    await $.ui.scroll({ ...WHEEL, by: -100_000 })
    const atStart = await threadOf(ui.find)

    expect(atEnd.join('\n')).toMatch(/word end\./)
    expect(world.copies).toEqual([huge])
    expect(atStart[0]).toBe('The start of this chat is too long to show here.')
    expect(atStart[2]).toMatch(/^…/)
    expect(atStart.join('\n')).not.toContain('Start')
    await ui.unmount()
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    test(`a table answer fits the pane on ${surface}`, async ($, on) => {
      const world = engine(on, { replies: [saying(TABLE)] })
      const ui = await opened($, surface)

      await ui.input({ key: 'ask', text: 'Who can lock her out?' })

      const lines = await threadOf(ui.find)
      expect(lines).toContain(
        '│ 1    │ A stranger │ sends 20 sign-ins for              │',
      )
      expect(lines).toContain(
        '│      │            │ dana@example.com; each gets 401    │',
      )
      expect(Math.max(...lines.map(line => line.length))).toBe(58)
      expect(
        world.logs.filter(log => log.startsWith('the thread view failed')),
      ).toEqual([])
      await ui.unmount()
    })
  }

  test('a long tool row is one line with its state first, and a press unfolds it', async ($, on) => {
    const description = `Read how the sign-in limit works in ${'src/'.repeat(12)}limit.ts`
    engine(on, {
      replies: [
        calling('t1', 'Bash', { command: 'ls', description }),
        saying('Done.'),
      ],
    })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'How?' })
    const folded = await threadOf(ui.find)
    await ui.press({ key: 'tool-t1' })
    const unfolded = await threadOf(ui.find)

    const row = folded.find(line => line.startsWith('✓ Bash Read how'))
    expect(row).toBe(
      '✓ Bash Read how the sign-in limit works in src/src/src/… ▸',
    )
    expect(unfolded).toContain(
      '✓ Bash Read how the sign-in limit works in src/src/src/… ▾',
    )
    expect(unfolded.join('')).toContain('limit.ts')
    await ui.unmount()
  })

  test('copy under an answer puts that answer on the clipboard', async ($, on) => {
    const world = engine(on)
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'copy-1' })

    expect(world.copies).toEqual(['It means nothing changes.'])
    expect(world.toasts).toEqual(['Copied the answer.'])
    await ui.unmount()
  })

  test('the thread stays at its end, the wheel scrolls it, and a new question goes back to the end', async ($, on) => {
    const long = Array.from(
      { length: 40 },
      (_, index) => `Line ${String(index)}.`,
    ).join('\n\n')
    engine(on, { replies: [saying(long), saying('Short.')] })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Long?' })
    const atEnd = await threadOf(ui.find)
    await $.ui.scroll({ ...WHEEL, by: -10 })
    const scrolled = await threadOf(ui.find)
    await ui.input({ key: 'ask', text: 'Short?' })
    const asked = await threadOf(ui.find)

    expect(atEnd).toContain('Line 39.')
    expect(atEnd.at(-1)).toMatch(/─ 100% ──$/)
    expect(scrolled).not.toContain('Line 39.')
    expect(scrolled.at(-1)).toMatch(/─ \d\d% ──$/)
    expect(asked).toContain('Short.')
    await ui.unmount()
  })

  test('a running tool spins on the frame clock, and stands still when motion is reduced', async ($, on) => {
    const world = engine(on, {
      replies: [calling('t1', 'Bash', { command: 'sleep 9' }), saying('Next.')],
      isToolHeld: true,
    })
    const ui = await opened($)

    const asking = ui.input({ key: 'ask', text: 'Wait' })
    await world.arrived
    const first = await threadOf(ui.find)
    await ui.advance(100)
    const next = await threadOf(ui.find)
    await ui.setMotionReduced(true)
    const still = await threadOf(ui.find)
    await ui.press({ key: 'stop' })
    await asking

    expect(first).toContain('⠋ Bash sleep 9')
    expect(next).toContain('⠙ Bash sleep 9')
    expect(still).toContain('• Bash sleep 9')
    await ui.unmount()
  })

  test('the thread takes the rows the quote and the footer leave, open switches included', async ($, on) => {
    engine(on)
    const ui = await opened($)

    const closed = (await ui.find({ type: 'Client' }))?.props['height']
    await ui.press({ key: 'tools' })
    const open = (await ui.find({ type: 'Client' }))?.props['height']

    expect(closed).toBe(26)
    expect(open).toBe(25)
    await ui.unmount()
  })

  test('inline, the thread is only as tall as what it holds', async ($, on) => {
    engine(on)
    await start($)
    await $.command.run({ command: 'oh-my-btw', args: '', ...TYPED })
    const ui = await $.ui.mount({
      plugin: 'oh-my-btw',
      surface: 'terminal',
      component: 'Pane',
      requestId: 'oh-my-btw',
      props: {
        ...PANE_PROPS,
        placement: 'inline',
        scroll: { offset: 0, bodyRows: 11 },
      },
    })

    const empty = (await ui.find({ type: 'Client' }))?.props['height']
    await ui.input({ key: 'ask', text: 'Why?' })
    const answered = (await ui.find({ type: 'Client' }))?.props['height']

    expect(empty).toBe(1)
    expect(answered).toBe(5)
    await ui.unmount()
  })

  test('VS Code has no Client, so the thread draws as plain rows', async ($, on) => {
    engine(on, {
      replies: [
        calling('t1', 'Read', { file_path: '/work/notes.txt' }),
        saying('Port 8080.'),
      ],
    })
    await start($)
    await $.command.run({ command: 'oh-my-btw', args: '', ...TYPED })
    const ui = await $.ui.mount({
      plugin: 'oh-my-btw',
      surface: 'vscode',
      component: 'Pane',
      requestId: 'oh-my-btw',
      props: PANE_PROPS,
    })

    await ui.input({ key: 'ask', text: 'Which port?' })

    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /notes\.txt/ }))?.text).toBe(
      '✓ Read /work/notes.txt',
    )
    expect((await ui.find({ type: 'Markdown' }))?.text).toBe('Port 8080.')
    await ui.unmount()
  })
})
