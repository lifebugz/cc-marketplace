import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ModelCompleteRequest,
  PluginOptions,
  Register,
  RenderSurface,
} from 'claude-code'

import type {
  Block,
  Chat,
  GroupId,
  Message,
  Mode,
  Row,
  Setup,
  ToolState,
} from '../types'
import { fittedOf, itemsOf, toolTextOf } from './layout'
import { cellsOf } from './markdown'
import type { HandBackForm, ToolUse } from './thread'
import {
  MAX_STEPS,
  NEEDS_A_TURN,
  STEP_CAP_NOTE,
  SUMMARY_ASK,
  aboutOf,
  copyRowOf,
  emptyChat,
  failureOf,
  freshChat,
  handBackAboutOf,
  handBackOf,
  lastAnswerOf,
  noAnswerOf,
  questionTextOf,
  reasonOf,
  scratchSystemOf,
  setupOf,
  sideTurnsOf,
  summaryHandBackOf,
  textOf,
  toApi,
  toolLabelOf,
  toolResultOf,
  toolUsesOf,
  withToolState,
  withUserText,
} from './thread'
import {
  GROUPS,
  MODE_LABELS,
  TOOL_SEARCH,
  refusalOf,
  scratchToolsOf,
  searchAnswerOf,
  serversOf,
  summaryOf,
  toolNoteOf,
  toolsOn,
} from './tools'

interface Ran {
  readonly state: ToolState
  readonly text: string
  readonly result?: unknown
}

const PANE = 'oh-my-btw'
const TOAST_MS = 6000
const REDRAW_WAIT_MS = 150
const MODE_IS_SET = 'The mode is set once you ask. Press New to change it.'
const PANE_OPEN = {
  id: PANE,
  title: 'oh my btw',
  focus: true,
  columns: 60,
} as const
const SCRATCH_MAX_TOKENS = 16000
const STATE_MARKS: Readonly<Record<ToolState, string>> = {
  runs: '…',
  done: '✓',
  failed: '✗',
  refused: '·',
  stopped: '·',
}
const HEADER_ROWS = 2
const INPUT_ROWS = 1
const FOOTER_GAP = 1
const TOOL_SWITCH_GAP = 2
const RULE_ROWS = 1
const FEWEST_THREAD_ROWS = 3
const BOX_HAS_TEXT =
  'Your prompt box has text in it. Send or clear it, then try again.'
const NO_SIDE_ANSWER = 'No side answer to bring back yet.'
const SEND_AS_CHOICES: readonly {
  readonly key: string
  readonly label: string
  readonly form: HandBackForm | 'summary'
}[] = [
  { key: 'send-thread', label: 'Thread', form: 'thread' },
  { key: 'send-last', label: 'Last Q&A', form: 'last' },
  { key: 'send-summary', label: 'Summary', form: 'summary' },
]
const SEND_AS_LABELS = [
  'Send as:',
  ...SEND_AS_CHOICES.map(choice => choice.label),
  'Cancel',
]
const SUMMARIZING_LABELS = ['Summarizing…', 'Cancel']

const chat = atom({ plugin: 'oh-my-btw', key: 'chat' } as const, emptyChat(0), {
  shape: 'chat-2',
})

let defaults: Setup = {
  mode: 'whole',
  groups: { files: true, web: true, shell: true, edit: false },
}
let hasFinishedTurn = false
let running: AbortController | undefined
let streamed = ''
let draft = ''
let wheel = 0
let pins = 0
let isViewBroken = false
let isViewShown = false
let sendAs: 'closed' | 'open' | AbortController = 'closed'

function defaultsOf(options: PluginOptions): Setup {
  return {
    mode: options['mode'] === 'from scratch' ? 'scratch' : 'whole',
    groups: {
      files: options['files'] !== false,
      web: options['web'] !== false,
      shell: options['shell'] !== false,
      edit: options['edit'] === true,
    },
  }
}

function redraw($: EngineInterface): void {
  $.ui.invalidate('ui.render')
}

async function change(
  $: EngineInterface,
  thread: number,
  edit: (now: Chat) => Chat,
): Promise<void> {
  await update($, chat, now => (now.thread === thread ? edit(now) : now))
}

async function followEnd($: EngineInterface): Promise<void> {
  if (isViewShown) {
    return
  }
  try {
    const { deny } = await $.ui.scroll({ in: PANE, to: 'end' })
    if (deny !== undefined) {
      $.ui.log(`could not show the end of the thread: ${deny}`, { to: 'debug' })
    }
  } catch (error) {
    $.ui.log(
      `could not show the end of the thread: ${reasonOf(error, $.plugin.name)}`,
      { to: 'debug' },
    )
  }
}

async function ringToBox($: EngineInterface): Promise<string | undefined> {
  const { deny } = await $.ui.focus({ requestId: PANE, key: 'ask' })
  return deny
}

async function backToBox($: EngineInterface): Promise<void> {
  try {
    await $.clock.sleep(REDRAW_WAIT_MS)
    if ((await ringToBox($)) === undefined) {
      return
    }
    await $.ui.open(PANE_OPEN)
    const deny = await ringToBox($)
    if (deny !== undefined) {
      $.ui.log(`could not move back to the text box: ${deny}`, { to: 'debug' })
    }
  } catch (error) {
    $.ui.log(
      `could not move back to the text box: ${reasonOf(error, $.plugin.name)}`,
      { to: 'debug' },
    )
  }
}

async function addRows(
  $: EngineInterface,
  thread: number,
  rows: readonly Row[],
): Promise<void> {
  await change($, thread, now => ({ ...now, rows: [...now.rows, ...rows] }))
  await followEnd($)
}

async function availableTools($: EngineInterface): Promise<readonly string[]> {
  const tools = await $.tool.list()
  const names = tools.map(tool => tool.name)
  const servers = serversOf(
    tools.filter(tool => tool.mcp).map(tool => tool.name),
  )
  await update($, chat, now => ({ ...now, servers }))
  return names
}

async function pickQuote($: EngineInterface): Promise<void> {
  const selected = (await $.ui.selection())?.text.trim() ?? ''
  if (selected !== '') {
    await update($, chat, now => ({ ...now, quote: selected }))
    return
  }
  if ((await read($, chat)).messages.length > 0) {
    return
  }
  const last = lastAnswerOf(await $.session.messages())?.trim() ?? ''
  await update($, chat, now =>
    now.messages.length > 0 ? now : { ...now, quote: last },
  )
}

async function scratchRequestOf(
  $: EngineInterface,
  messages: readonly Message[],
  on: readonly string[],
): Promise<ModelCompleteRequest> {
  const tools = scratchToolsOf(on)
  return {
    model: await $.session.model(),
    system: scratchSystemOf(await $.session.cwd()),
    prompt: toApi(messages),
    maxTokens: SCRATCH_MAX_TOKENS,
    ...(tools.length > 0 ? { tools } : {}),
  }
}

async function replyOf(
  $: EngineInterface,
  mode: Mode,
  messages: readonly Message[],
  on: readonly string[],
  signal: AbortSignal,
): Promise<readonly Block[] | string> {
  const stream =
    mode === 'whole'
      ? $.model.stream({ from: {}, prompt: toApi(messages) }, { signal })
      : $.model.stream(await scratchRequestOf($, messages, on), { signal })
  try {
    for await (const piece of stream) {
      streamed += piece.text
      redraw($)
      await followEnd($)
    }
  } catch (error) {
    return `Could not ask: ${reasonOf(error, $.plugin.name)}`
  } finally {
    streamed = ''
  }
  const result = await stream.result
  if (!result.isAnswered) {
    return failureOf(result)
  }
  return result.content ?? [{ type: 'text', text: result.text }]
}

async function callTool(
  $: EngineInterface,
  use: ToolUse,
  signal: AbortSignal,
): Promise<Ran> {
  try {
    const ran = await $.agent.call(
      { tool: use.name, input: { ...use.input } },
      { signal },
    )
    if (ran.deny !== undefined) {
      return { state: signal.aborted ? 'stopped' : 'failed', text: ran.deny }
    }
    if (ran.isError === true) {
      return { state: 'failed', text: ran.text ?? 'The tool failed.' }
    }
    return { state: 'done', text: ran.text ?? '', result: ran.result }
  } catch (error) {
    return { state: 'failed', text: reasonOf(error, $.plugin.name) }
  }
}

async function runTool(
  $: EngineInterface,
  thread: number,
  use: ToolUse,
  available: readonly string[],
  signal: AbortSignal,
): Promise<Block> {
  if (signal.aborted) {
    return toolResultOf(use.id, 'Stopped by the user.', true)
  }
  const now = await read($, chat)
  const setup = setupOf(now, defaults)
  const on = toolsOn(available, setup.groups, now.serversOn)
  const refusal = refusalOf(setup.mode, use.name, use.input, on)
  const label = toolLabelOf(use.name, use.input)
  await addRows($, thread, [
    {
      kind: 'tool',
      id: use.id,
      label,
      state: refusal === undefined ? 'runs' : 'refused',
    },
  ])
  if (refusal !== undefined) {
    return toolResultOf(use.id, refusal, true)
  }
  const ran = await callTool($, use, signal)
  await change($, thread, current => ({
    ...current,
    rows: withToolState(current.rows, use.id, ran.state),
  }))
  if (use.name === TOOL_SEARCH && ran.state === 'done') {
    const described = await $.tool.list()
    return toolResultOf(
      use.id,
      searchAnswerOf(ran.result, on, described),
      false,
    )
  }
  return toolResultOf(use.id, ran.text, ran.state !== 'done')
}

async function tellTools(
  $: EngineInterface,
  thread: number,
  available: readonly string[],
): Promise<Chat> {
  await change($, thread, now => {
    const setup = setupOf(now, defaults)
    const note = toolNoteOf(
      setup.mode,
      toolsOn(available, setup.groups, now.serversOn),
    )
    return note === '' || note === now.toldTools
      ? now
      : {
          ...now,
          messages: withUserText(now.messages, note),
          toldTools: note,
        }
  })
  return read($, chat)
}

async function step(
  $: EngineInterface,
  thread: number,
  signal: AbortSignal,
): Promise<'done' | 'more'> {
  const available = await availableTools($)
  const now = await tellTools($, thread, available)
  if (now.thread !== thread) {
    return 'done'
  }
  const setup = setupOf(now, defaults)
  const on = toolsOn(available, setup.groups, now.serversOn)
  const reply = await replyOf($, setup.mode, now.messages, on, signal)
  if (typeof reply === 'string') {
    await change($, thread, current => ({
      ...current,
      messages: [...current.messages, noAnswerOf(reply)],
    }))
    await addRows($, thread, [{ kind: 'note', text: reply }])
    return 'done'
  }
  const text = textOf(reply)
  await change($, thread, current => ({
    ...current,
    messages: [...current.messages, { role: 'assistant', content: reply }],
    rows:
      text === '' ? current.rows : [...current.rows, { kind: 'answer', text }],
  }))
  await followEnd($)
  const uses = toolUsesOf(reply)
  if (uses.length === 0) {
    return 'done'
  }
  const results: Block[] = []
  for (const use of uses) {
    results.push(await runTool($, thread, use, available, signal))
  }
  await change($, thread, current => ({
    ...current,
    messages: [...current.messages, { role: 'user', content: results }],
  }))
  if (signal.aborted) {
    await addRows($, thread, [{ kind: 'note', text: 'Stopped.' }])
    return 'done'
  }
  return 'more'
}

async function answer(
  $: EngineInterface,
  thread: number,
  signal: AbortSignal,
): Promise<void> {
  for (let count = 0; count < MAX_STEPS; count += 1) {
    if ((await step($, thread, signal)) === 'done') {
      return
    }
  }
  await addRows($, thread, [{ kind: 'note', text: STEP_CAP_NOTE }])
}

async function ask($: EngineInterface, question: string): Promise<void> {
  if (question === '') {
    return
  }
  if (running !== undefined) {
    $.ui.toast('Wait for this answer, or press Stop.', { timeoutMs: TOAST_MS })
    return
  }
  const stop = new AbortController()
  running = stop
  draft = ''
  pins += 1
  redraw($)
  try {
    const now = await read($, chat)
    const setup = setupOf(now, defaults)
    const you: Row = { kind: 'you', text: question }
    if (setup.mode === 'whole' && !hasFinishedTurn) {
      await addRows($, now.thread, [you, { kind: 'note', text: NEEDS_A_TURN }])
      return
    }
    await change($, now.thread, current => ({
      ...current,
      setup,
      toldQuote: current.quote,
      rows: [...current.rows, you],
      messages: withUserText(
        current.messages,
        questionTextOf(current, setup.mode, question),
      ),
    }))
    await answer($, now.thread, stop.signal)
  } catch (error) {
    $.ui.log(`side chat failed: ${reasonOf(error, $.plugin.name)}`, {
      to: 'debug',
    })
    $.ui.toast(`The side chat failed (${reasonOf(error, $.plugin.name)})`, {
      timeoutMs: TOAST_MS,
    })
  } finally {
    running = undefined
    redraw($)
  }
}

function closeSendAs(): void {
  if (sendAs instanceof AbortController) {
    sendAs.abort()
  }
  sendAs = 'closed'
}

async function startNew($: EngineInterface): Promise<void> {
  running?.abort()
  closeSendAs()
  await update($, chat, freshChat)
  await backToBox($)
}

async function switchMode($: EngineInterface): Promise<void> {
  if ((await read($, chat)).messages.length > 0) {
    $.ui.toast(MODE_IS_SET, { timeoutMs: TOAST_MS })
  }
  await update($, chat, now => {
    const setup = setupOf(now, defaults)
    const mode: Mode = setup.mode === 'whole' ? 'scratch' : 'whole'
    return now.messages.length > 0 ? now : { ...now, setup: { ...setup, mode } }
  })
  await backToBox($)
}

async function toggleGroup($: EngineInterface, id: GroupId): Promise<void> {
  await update($, chat, now => {
    const setup = setupOf(now, defaults)
    return {
      ...now,
      setup: { ...setup, groups: { ...setup.groups, [id]: !setup.groups[id] } },
    }
  })
  await backToBox($)
}

async function toggleServer($: EngineInterface, server: string): Promise<void> {
  await update($, chat, now => ({
    ...now,
    serversOn: now.serversOn.includes(server)
      ? now.serversOn.filter(on => on !== server)
      : [...now.serversOn, server],
  }))
  await backToBox($)
}

async function toggleTools($: EngineInterface): Promise<void> {
  const now = await update($, chat, current => ({
    ...current,
    isToolsOpen: !current.isToolsOpen,
  }))
  if (now.isToolsOpen) {
    await availableTools($)
  }
  await backToBox($)
}

async function copyAnswer(
  $: EngineInterface,
  index: number,
  surface: RenderSurface,
): Promise<void> {
  const row = (await read($, chat)).rows[index]
  if (row?.kind !== 'answer') {
    return
  }
  const copied = await $.ui.copy({ text: row.text, surface })
  $.ui.toast(
    copied.isCopied
      ? 'Copied the answer.'
      : `Could not copy the answer (${copied.reason})`,
    { timeoutMs: TOAST_MS },
  )
}

function wrappedRowsOf(
  labels: readonly string[],
  gap: number,
  columns: number,
): number {
  let rows = 1
  let used = 0
  for (const label of labels) {
    const cells = cellsOf(label)
    if (used > 0 && used + gap + cells > columns) {
      rows += 1
      used = cells
    } else {
      used += (used > 0 ? gap : 0) + cells
    }
  }
  return rows
}

async function isBoxEmpty($: EngineInterface): Promise<boolean> {
  if ((await $.prompt.read()).text.trim() === '') {
    return true
  }
  $.ui.toast(BOX_HAS_TEXT, { timeoutMs: TOAST_MS })
  return false
}

async function fillBox($: EngineInterface, text: string): Promise<boolean> {
  const filled = await $.prompt.fill({ text, mode: 'replace' })
  if (!filled.isFilled) {
    $.ui.toast(
      `Could not fill the prompt box (${filled.refusal ?? 'refused'})`,
      { timeoutMs: TOAST_MS },
    )
  }
  return filled.isFilled
}

async function toggleSendAs($: EngineInterface): Promise<void> {
  if (sendAs !== 'closed') {
    closeSendAs()
  } else if (sideTurnsOf((await read($, chat)).rows).length === 0) {
    $.ui.toast(NO_SIDE_ANSWER, { timeoutMs: TOAST_MS })
    return
  } else {
    sendAs = 'open'
  }
  redraw($)
  await backToBox($)
}

async function cancelSendAs($: EngineInterface): Promise<void> {
  closeSendAs()
  redraw($)
  await backToBox($)
}

async function sendTurns(
  $: EngineInterface,
  form: HandBackForm,
): Promise<void> {
  const now = await read($, chat)
  const turns = sideTurnsOf(now.rows)
  if (turns.length === 0) {
    $.ui.toast(NO_SIDE_ANSWER, { timeoutMs: TOAST_MS })
    return
  }
  if (!(await isBoxEmpty($))) {
    return
  }
  const about = handBackAboutOf(
    now.quote,
    lastAnswerOf(await $.session.messages()),
  )
  if (await fillBox($, handBackOf(form, about, turns))) {
    sendAs = 'closed'
    redraw($)
  }
}

async function summaryOfChat(
  $: EngineInterface,
  now: Chat,
  signal: AbortSignal,
): Promise<string> {
  const messages = withUserText(now.messages, SUMMARY_ASK)
  const result =
    setupOf(now, defaults).mode === 'whole'
      ? await $.model.complete(
          { from: {}, prompt: toApi(messages) },
          { signal },
        )
      : await $.model.complete(await scratchRequestOf($, messages, []), {
          signal,
        })
  if (!result.isAnswered) {
    throw new Error(failureOf(result))
  }
  const text = textOf(result.content ?? [{ type: 'text', text: result.text }])
  if (text === '') {
    throw new Error('The model sent no summary.')
  }
  return text
}

async function sendSummary($: EngineInterface): Promise<void> {
  if (sendAs instanceof AbortController || !(await isBoxEmpty($))) {
    return
  }
  const now = await read($, chat)
  if (sideTurnsOf(now.rows).length === 0) {
    $.ui.toast(NO_SIDE_ANSWER, { timeoutMs: TOAST_MS })
    return
  }
  const stop = new AbortController()
  sendAs = stop
  redraw($)
  try {
    const summary = await summaryOfChat($, now, stop.signal)
    if (sendAs !== stop || (await read($, chat)).thread !== now.thread) {
      return
    }
    sendAs = 'open'
    if (!(await isBoxEmpty($))) {
      return
    }
    const about = handBackAboutOf(
      now.quote,
      lastAnswerOf(await $.session.messages()),
    )
    if (await fillBox($, summaryHandBackOf(about, summary))) {
      sendAs = 'closed'
    }
  } catch (error) {
    if (sendAs === stop) {
      sendAs = 'open'
      $.ui.toast(`Could not summarize (${reasonOf(error, $.plugin.name)})`, {
        timeoutMs: TOAST_MS,
      })
    }
  } finally {
    redraw($)
  }
}

async function open($: EngineInterface, question: string): Promise<void> {
  pins += 1
  await pickQuote($)
  await availableTools($)
  const opened = await $.ui.open(PANE_OPEN)
  if (!opened.isPlaced) {
    $.ui.toast(`Could not open the side chat (${opened.reason})`, {
      timeoutMs: TOAST_MS,
    })
  }
  await followEnd($)
  void ask($, question)
}

export const register: Register = (on, options) => {
  defaults = defaultsOf(options)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'oh-my-btw',
      description:
        "Ask about the text you selected, or Claude's last answer, in a side chat that adds nothing to this one",
      argumentHint: '[question]',
      immediate: true,
    })
    hasFinishedTurn = (await $.session.turns()) > 0
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      running?.abort()
      closeSendAs()
      hasFinishedTurn = false
      await update($, chat, now => ({
        ...emptyChat(now.thread + 1),
        servers: now.servers,
      }))
    }
    return next(e)
  })

  on('turn.complete', async (_$, e, next) => {
    if (e.agentId === undefined) {
      hasFinishedTurn = true
    }
    return next(e)
  })

  on('command.run', { command: 'oh-my-btw' }, async ($, e) => {
    await open($, e.args.trim())
    return {}
  })

  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (!isViewShown || e.origin.kind !== 'person') {
      return next(e)
    }
    wheel += e.by
    redraw($)
    return {}
  })

  on('ui.message', { requestId: PANE }, async ($, e, next) => {
    const row = copyRowOf(e.data)
    if (row !== undefined) {
      await copyAnswer($, row, e.surface)
    }
    return next(e)
  })

  on('ui.fault', { requestId: PANE }, async ($, e, next) => {
    isViewBroken = true
    $.ui.log(`the thread view failed (${e.phase}): ${e.reason}`, {
      to: 'debug',
    })
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Markdown, Text } = $.ui.resolve(e)
    const now = await read($, chat)
    const setup = setupOf(now, defaults)
    const isWhole = setup.mode === 'whole'
    const columns = e.props.bodyColumns
    const thread = fittedOf(now.rows, streamed, running !== undefined)
    const modeLabel = MODE_LABELS[setup.mode]
    const toolsLabel = now.isToolsOpen ? 'Tools ▴' : 'Tools'
    const toMainLabel = sendAs === 'closed' ? 'To main' : 'To main ▴'
    const isSummarizing = sendAs instanceof AbortController
    const footer = [
      running === undefined ? 'New' : 'Stop',
      '·',
      modeLabel,
      '·',
      toolsLabel,
      '·',
      toMainLabel,
    ]
    const switches = [
      ...GROUPS.map(group => group.label),
      ...(isWhole ? now.servers : []),
    ].map(label => `✓ ${label}`)
    const chromeRows =
      HEADER_ROWS +
      INPUT_ROWS +
      wrappedRowsOf(footer, FOOTER_GAP, columns) +
      (sendAs === 'closed'
        ? 0
        : wrappedRowsOf(
            isSummarizing ? SUMMARIZING_LABELS : SEND_AS_LABELS,
            TOOL_SWITCH_GAP,
            columns,
          )) +
      (now.isToolsOpen ? wrappedRowsOf(switches, TOOL_SWITCH_GAP, columns) : 0)
    const room = Math.max(
      FEWEST_THREAD_ROWS,
      e.props.scroll.bodyRows - chromeRows,
    )
    const isDocked = e.props.placement !== 'inline'
    const viewOf = (): JSX.Element | undefined => {
      if (
        isViewBroken ||
        (e.surface !== 'terminal' && e.surface !== 'desktop')
      ) {
        return undefined
      }
      const { Client } = $.ui.resolve(e)
      const props = { ...thread, wheel, pin: pins }
      const height = isDocked
        ? room
        : Math.min(room, itemsOf(thread, columns, []).length + RULE_ROWS)
      return (
        <Box mono flexDirection="column">
          <Client
            key="thread"
            module="./thread-view.tsx"
            width="100%"
            height={height}
            props={props}
          />
        </Box>
      )
    }
    const view = viewOf()
    isViewShown = view !== undefined
    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text color="claude">▎ </Text>
          {aboutOf(now.quote, columns)}
        </Text>
        <Text wrap="truncate-end">
          <Text color="claude">▎ </Text>
          <Text dimColor>{summaryOf(setup, now.serversOn)}</Text>
        </Text>
        {view ?? (
          <Box flexDirection="column" overflowY="scroll">
            {now.rows.map(row => {
              if (row.kind === 'you') {
                return (
                  <Box flexDirection="row" marginTop={1}>
                    <Text color="claude" weight="bold">
                      ›{' '}
                    </Text>
                    <Text weight="bold">{row.text}</Text>
                  </Box>
                )
              }
              if (row.kind === 'tool') {
                return (
                  <Text dimColor wrap="truncate-end">
                    {`${STATE_MARKS[row.state]} ${toolTextOf(row)}`}
                  </Text>
                )
              }
              if (row.kind === 'answer') {
                return <Markdown text={row.text} />
              }
              return <Text dimColor>{row.text}</Text>
            })}
            {streamed !== '' && <Markdown text={streamed} />}
            {running !== undefined && streamed === '' && (
              <Text dimColor>…</Text>
            )}
          </Box>
        )}
        <Input
          key="ask"
          placeholder="Ask about it"
          submitLabel="ask"
          value={draft}
          autoFocus
          onInput={value => {
            draft = value
          }}
          onSubmit={value => {
            void ask($, value.trim())
          }}
        />
        <Box flexDirection="row" flexWrap="wrap" columnGap={FOOTER_GAP}>
          {running === undefined ? (
            <Button
              key="new"
              plain
              onPress={async () => {
                await startNew($)
              }}
            >
              New
            </Button>
          ) : (
            <Button
              key="stop"
              plain
              onPress={async () => {
                running?.abort()
                await backToBox($)
              }}
            >
              Stop
            </Button>
          )}
          <Text dimColor>·</Text>
          <Button
            key="mode"
            plain
            dimColor={now.messages.length > 0}
            onPress={async () => {
              await switchMode($)
            }}
          >
            {modeLabel}
          </Button>
          <Text dimColor>·</Text>
          <Button
            key="tools"
            plain
            onPress={async () => {
              await toggleTools($)
            }}
          >
            {toolsLabel}
          </Button>
          <Text dimColor>·</Text>
          <Button
            key="hand-back"
            plain
            onPress={async () => {
              await toggleSendAs($)
            }}
          >
            {toMainLabel}
          </Button>
        </Box>
        {sendAs !== 'closed' && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={TOOL_SWITCH_GAP}>
            <Text dimColor>{isSummarizing ? 'Summarizing…' : 'Send as:'}</Text>
            {!isSummarizing &&
              SEND_AS_CHOICES.map(choice => (
                <Button
                  key={choice.key}
                  plain
                  onPress={async () => {
                    await (choice.form === 'summary'
                      ? sendSummary($)
                      : sendTurns($, choice.form))
                  }}
                >
                  {choice.label}
                </Button>
              ))}
            <Button
              key="send-cancel"
              plain
              onPress={async () => {
                await cancelSendAs($)
              }}
            >
              Cancel
            </Button>
          </Box>
        )}
        {now.isToolsOpen && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={TOOL_SWITCH_GAP}>
            {GROUPS.map(group => (
              <Button
                key={group.id}
                plain
                dimColor={!setup.groups[group.id]}
                onPress={async () => {
                  await toggleGroup($, group.id)
                }}
              >
                {`${setup.groups[group.id] ? '✓' : '·'} ${group.label}`}
              </Button>
            ))}
            {isWhole &&
              now.servers.map(server => (
                <Button
                  key={`mcp-${server}`}
                  plain
                  dimColor={!now.serversOn.includes(server)}
                  onPress={async () => {
                    await toggleServer($, server)
                  }}
                >
                  {`${now.serversOn.includes(server) ? '✓' : '·'} ${server}`}
                </Button>
              ))}
          </Box>
        )}
      </Box>
    )
  })
}
