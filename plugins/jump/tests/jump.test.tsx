import type { On, SessionMessage } from 'claude-code'
import type { Engine, Mounted } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

interface Said {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly uuid: string
  readonly isToolResult?: boolean
}

interface World {
  conversation: readonly Said[]
  readonly reads: string[]
  readonly toasts: string[]
  readonly opened: string[]
}

const TYPED = {
  command: 'jump',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 120 },
} as const

const BUG_HUNT: readonly Said[] = [
  { role: 'user', text: 'Find the bug', uuid: 'u1' },
  { role: 'assistant', text: 'I will read the log first.', uuid: 'a1' },
  { role: 'assistant', text: '', uuid: 'tool1' },
  { role: 'user', text: '', uuid: 'result1', isToolResult: true },
  { role: 'assistant', text: '## The cause\nA missing await.', uuid: 'a2' },
  { role: 'user', text: 'Fix it', uuid: 'u2' },
  { role: 'assistant', text: 'Fixed in login.ts.', uuid: 'a3' },
]

const NEXT_TURN: readonly Said[] = [
  { role: 'user', text: 'Add a test', uuid: 'u3' },
  { role: 'assistant', text: 'Added login.test.ts.', uuid: 'a4' },
]

function messageOf(said: Said): SessionMessage {
  return {
    role: said.role,
    text: said.text,
    toolUses: [],
    uuid: said.uuid,
    ...(said.isToolResult === true
      ? {
          toolResults: [
            { tool_use_id: 't', text: 'ok', isError: false, result: 'ok' },
          ],
        }
      : {}),
  }
}

function engine(on: On, conversation: readonly Said[]): World {
  const world: World = {
    conversation,
    reads: [],
    toasts: [],
    opened: [],
  }
  on('command.register', () => ({ value: { command: 'jump' } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('session.messages', (_$, e) => {
    world.reads.push(e.after === undefined ? 'newest' : `after ${e.after}`)
    if (e.after === undefined) {
      return { value: world.conversation.map(messageOf) }
    }
    const anchor = world.conversation.findIndex(said => said.uuid === e.after)
    return anchor === -1
      ? { value: { deny: `no row ${e.after}` } }
      : { value: world.conversation.slice(anchor + 1).map(messageOf) }
  })
  on('ui.open', (_$, e) => {
    world.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.toast', (_$, e) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  return world
}

async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

async function finishTurn($: Engine, agentId?: string): Promise<void> {
  await $.turn.complete({
    answer: 'done',
    durationMs: 1,
    isAborted: false,
    turnId: 'turn',
    reason: 'answer',
    ...(agentId === undefined ? {} : { agentId }),
  })
}

async function list($: Engine): Promise<Mounted<'terminal', 'Pane'>> {
  return $.ui.mount({
    plugin: 'jump',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'jump',
    props: {
      title: 'Responses',
      isFocused: true,
      bodyColumns: 40,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    },
  })
}

async function labels($: Engine): Promise<(string | undefined)[]> {
  const ui = await list($)
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  return buttons.map(button => button.text)
}

describe('/jump', () => {
  test('lists the last text of each turn and leaves no row', async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)

    expect(await $.command.run(TYPED)).toEqual({})
    expect(world.opened).toEqual(['jump'])
    expect(await labels($)).toEqual(['1. The cause', '2. Fixed in login.ts.'])
  })

  test(
    'lists every text block when Stop at is every',
    { options: { stopAt: 'every' } },
    async ($, on) => {
      engine(on, BUG_HUNT)
      await start($)

      expect(await labels($)).toEqual([
        '1. I will read the log first.',
        '2. The cause',
        '3. Fixed in login.ts.',
      ])
    },
  )

  test('starts on the newest response and cuts a long line', async ($, on) => {
    engine(on, [
      ...BUG_HUNT,
      { role: 'user', text: 'Explain', uuid: 'u9' },
      { role: 'assistant', text: 'word '.repeat(40), uuid: 'a9' },
    ])
    await start($)
    const ui = await list($)
    const buttons = await ui.findAll({ type: 'Button' })

    expect(buttons.map(button => button.props['autoFocus'])).toEqual([
      undefined,
      undefined,
      true,
    ])
    expect(buttons.at(-1)?.text).toHaveLength(38)
    expect(buttons.at(-1)?.text.endsWith('…')).toBe(true)
    await ui.unmount()
  })

  test('says so when nothing was answered yet, and opens no list', async ($, on) => {
    const world = engine(on, [{ role: 'user', text: 'Hello', uuid: 'u1' }])
    await start($)

    expect(await $.command.run(TYPED)).toEqual({})
    expect(world.opened).toEqual([])
    expect(world.toasts).toEqual(['No responses yet.'])
  })

  test('a press that cannot scroll says why', async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)
    const ui = await list($)

    await ui.press({ key: 'a2' })

    expect(world.toasts).toEqual([
      'Could not go to that response (no implementation for ui.scroll)',
    ])
    await ui.unmount()
  })
})

describe('the list follows the conversation', () => {
  test('a finished turn adds its response by reading on from the last row', async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)
    world.conversation = [...BUG_HUNT, ...NEXT_TURN]

    await finishTurn($)

    expect(world.reads).toEqual(['newest', 'after a3'])
    expect(await labels($)).toEqual([
      '1. The cause',
      '2. Fixed in login.ts.',
      '3. Added login.test.ts.',
    ])
  })

  test("a subagent's turn reads nothing", async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)

    await finishTurn($, 'agent-1')

    expect(world.reads).toEqual(['newest'])
  })

  test('a compaction keeps the responses from before it', async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)
    world.conversation = [
      { role: 'user', text: 'Summary of the bug hunt', uuid: 'summary' },
      ...NEXT_TURN,
    ]

    await finishTurn($)

    expect(world.reads).toEqual(['newest', 'after a3', 'newest'])
    expect(await labels($)).toEqual([
      '1. The cause',
      '2. Fixed in login.ts.',
      '3. Added login.test.ts.',
    ])
  })

  test('a rewind drops the responses after it', async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)
    world.conversation = [...BUG_HUNT.slice(0, 5), ...NEXT_TURN]

    await finishTurn($)

    expect(world.reads).toEqual(['newest', 'after a3', 'newest'])
    expect(await labels($)).toEqual(['1. The cause', '2. Added login.test.ts.'])
  })

  test('/clear empties it', async ($, on) => {
    const world = engine(on, BUG_HUNT)
    await start($)
    world.conversation = []

    await $.session.end({
      reason: 'clear',
      sessionId: 'old',
      resume: { id: 'old' },
    })

    expect(await labels($)).toEqual([])
    expect(await $.command.run(TYPED)).toEqual({})
    expect(world.toasts).toEqual(['No responses yet.'])
  })
})
