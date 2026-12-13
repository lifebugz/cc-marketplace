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
}

interface World {
  readonly requests: ModelCompleteInput[]
  readonly calls: AgentCallArgs[]
  readonly toasts: string[]
  readonly fills: string[]
  readonly opened: PaneOpenArgs[]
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
    fills: [],
    opened: [],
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
  on('ui.toast', (_$, e) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  on('model.complete', (_$, e) => {
    const reply =
      replies[Math.min(world.requests.length, replies.length - 1)] ?? []
    world.requests.push(e)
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
  on('prompt.read', () => ({ value: { text: stage.box ?? '', cursor: 0 } }))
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

async function pane($: Engine): Promise<Mounted<'terminal', 'Pane'>> {
  return $.ui.mount({
    plugin: 'oh-my-btw',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'oh-my-btw',
    props: {
      title: 'oh my btw',
      isFocused: true,
      bodyColumns: 58,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  })
}

async function opened($: Engine): Promise<Mounted<'terminal', 'Pane'>> {
  await start($)
  await $.command.run({ command: 'oh-my-btw', args: '', ...TYPED })
  return pane($)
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
    const about = await selected.find({ type: 'Text', text: /^About:/ })

    expect(about?.text).toBe(`About: "${SELECTED}"`)
    await selected.unmount()
  })

  test("with nothing selected the quote is Claude's last answer", async ($, on) => {
    engine(on)
    const ui = await opened($)
    const about = await ui.find({ type: 'Text', text: /^About:/ })

    expect(about?.text).toBe(`About: "${LAST_ANSWER}"`)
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
    expect(
      (await ui.find({ type: 'Markdown', text: /nothing changes/ }))?.text,
    ).toBe('It means nothing changes.')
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
    expect(
      (await ui.find({ type: 'Text', text: /finished reply/ }))?.text,
    ).toContain('Switch to From scratch')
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
    expect(
      (await ui.find({ type: 'Text', text: /Read \/work\/notes\.txt/ }))?.text,
    ).toBe('● Read /work/notes.txt ✓')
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
    expect(
      (await ui.find({ type: 'Text', text: /Edit \/work\/a/ }))?.text,
    ).toBe('● Edit /work/a (refused)')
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

    await ui.press({ key: 'mcp' })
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
    expect((await ui.find({ type: 'Text', text: /40 steps/ }))?.text).toBe(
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

    expect((await ui.find({ type: 'Text', text: /Bash sleep 9/ }))?.text).toBe(
      '● Bash sleep 9 (stopped)',
    )
    expect((await ui.find({ type: 'Text', text: /^Stopped\.$/ }))?.text).toBe(
      'Stopped.',
    )
    expect(await ui.find({ type: 'Button', key: 'new' })).toBeDefined()
    await ui.unmount()
  })

  test('New empties the thread and unlocks the mode', async ($, on) => {
    const world = engine(on)
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'new' })
    await ui.press({ key: 'mode' })

    expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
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

    expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
    await ui.unmount()
  })
})

describe('Chat in main session', () => {
  test('quotes the last side answer into an empty prompt box', async ($, on) => {
    const world = engine(on, { replies: [saying('It means\n\nno change.')] })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'hand-back' })

    expect(world.fills).toEqual(['> It means\n>\n> no change.\n\n'])
    await ui.unmount()
  })

  test('leaves a prompt box that has text in it alone', async ($, on) => {
    const world = engine(on, { box: 'my draft' })
    const ui = await opened($)

    await ui.input({ key: 'ask', text: 'Why?' })
    await ui.press({ key: 'hand-back' })

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual([
      'Your prompt box has text in it. Send or clear it, then try again.',
    ])
    await ui.unmount()
  })

  test('says so when there is no side answer yet', async ($, on) => {
    const world = engine(on)
    const ui = await opened($)

    await ui.press({ key: 'hand-back' })

    expect(world.fills).toEqual([])
    expect(world.toasts).toEqual(['No side answer to bring back yet.'])
    await ui.unmount()
  })
})
