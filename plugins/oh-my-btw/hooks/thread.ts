import type { ApiMessage, ModelCompleteResult } from 'claude-code'

import type {
  Block,
  Chat,
  Message,
  Mode,
  Row,
  Setup,
  ToolState,
} from '../types'

export interface ToolUse {
  readonly id: string
  readonly name: string
  readonly input: Readonly<Record<string, unknown>>
}

export interface Said {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

export interface SideTurn {
  readonly question: string
  readonly answer: string
}

export type About =
  | { readonly kind: 'none' }
  | { readonly kind: 'last answer' }
  | { readonly kind: 'text'; readonly text: string }

export type HandBackForm = 'thread' | 'last'

export const MAX_STEPS = 40

const LABEL_FIELDS = [
  'file_path',
  'notebook_path',
  'filePath',
  'description',
  'command',
  'query',
  'url',
  'path',
  'pattern',
]
const LABEL_LENGTH = 1000

const FRAMING = [
  'This is a side chat. The user opened it beside the main conversation above to ask about one part of it.',
  'Answer their questions about the quoted text, and do what they ask here with the tools that are on.',
  'Do not go on with the main task by yourself: nothing said here reaches the main conversation.',
].join(' ')

export const STEP_CAP_NOTE = `Stopped after ${String(MAX_STEPS)} steps. Ask a follow-up to go on.`

export const SUMMARY_ASK = [
  'Write a short summary of this side chat for the agent of the main conversation, who has not seen it.',
  'Say what I asked, what you found or decided, and what is still open.',
  'Plain text or a few bullets, at most 150 words. Do not call tools.',
].join(' ')

const THREAD_LEAD = 'Here is a side chat I had about part of this conversation:'
const SUMMARY_LEAD =
  'Here is a summary of a side chat I had about part of this conversation:'

export const NEEDS_A_TURN =
  'Whole chat works once the main chat has a finished reply. Switch to From scratch, or ask again after Claude answers.'

export function emptyChat(thread: number): Chat {
  return {
    thread,
    servers: [],
    serversOn: [],
    isToolsOpen: false,
    quote: '',
    toldQuote: '',
    toldTools: '',
    rows: [],
    messages: [],
  }
}

export function freshChat(chat: Chat): Chat {
  return {
    ...emptyChat(chat.thread + 1),
    servers: chat.servers,
    isToolsOpen: chat.isToolsOpen,
    quote: chat.quote,
  }
}

export function setupOf(chat: Chat, defaults: Setup): Setup {
  return chat.setup ?? defaults
}

export function lastAnswerOf(said: readonly Said[]): string | undefined {
  return said.findLast(
    message => message.role === 'assistant' && message.text.trim() !== '',
  )?.text
}

export function aboutOf(quote: string, columns: number): string {
  const lines = quote
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
  if (lines.length === 0) {
    return 'Nothing quoted. Ask anything.'
  }
  const shown = lines.slice(0, 2).join(' / ')
  const room = Math.max(8, columns - 4)
  const isCut = lines.length > 2 || shown.length > room
  return `"${isCut ? `${shown.slice(0, room)}…` : shown}"`
}

function quoteBlockOf(quote: string): string {
  return quote === '' ? '' : `<quoted_text>\n${quote}\n</quoted_text>\n\n`
}

export function questionTextOf(
  chat: Chat,
  mode: Mode,
  question: string,
): string {
  const isFirst = chat.messages.length === 0
  const quote =
    isFirst || chat.quote !== chat.toldQuote ? quoteBlockOf(chat.quote) : ''
  const framing = isFirst && mode === 'whole' ? `${FRAMING}\n\n` : ''
  return `${framing}${quote}${question}`
}

export function scratchSystemOf(cwd: string): string {
  return [
    'You are a side chat in Claude Code.',
    'The user quotes a piece of text, often part of an answer Claude gave in their main conversation, and asks about it.',
    'You see only that text and their messages, not the conversation it came from.',
    'Answer plainly and to the point. Use tools only to answer the question.',
    `Working directory: ${cwd}`,
  ].join('\n')
}

export function withUserText(
  messages: readonly Message[],
  text: string,
): readonly Message[] {
  const last = messages.at(-1)
  const block: Block = { type: 'text', text }
  if (last?.role === 'user') {
    return [
      ...messages.slice(0, -1),
      { role: 'user', content: [...last.content, block] },
    ]
  }
  return [...messages, { role: 'user', content: [block] }]
}

export function noAnswerOf(failure: string): Message {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: `[No answer: ${failure}]` }],
  }
}

export function toApi(messages: readonly Message[]): ApiMessage[] {
  return messages.map(message => ({
    role: message.role,
    content: message.content.map(block => ({ ...block })),
  }))
}

export function textOf(content: readonly Block[]): string {
  return content
    .flatMap(block =>
      block.type === 'text' && typeof block['text'] === 'string'
        ? [block['text']]
        : [],
    )
    .join('')
    .trim()
}

function recordOf(
  value: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const entries: [string, unknown][] = Object.entries(value)
  return Object.fromEntries(entries)
}

export function copyRowOf(data: unknown): number | undefined {
  const row = recordOf(data)?.['copy']
  return typeof row === 'number' && Number.isInteger(row) && row >= 0
    ? row
    : undefined
}

export function toolUsesOf(content: readonly Block[]): readonly ToolUse[] {
  return content.flatMap(block => {
    const id = block['id']
    const name = block['name']
    const input = recordOf(block['input'])
    return block.type === 'tool_use' &&
      typeof id === 'string' &&
      typeof name === 'string' &&
      input !== undefined
      ? [{ id, name, input }]
      : []
  })
}

export function toolResultOf(
  id: string,
  content: string,
  isError: boolean,
): Block {
  return {
    type: 'tool_result',
    tool_use_id: id,
    content: content === '' ? '(no output)' : content,
    ...(isError ? { is_error: true } : {}),
  }
}

export function toolLabelOf(
  name: string,
  input: Readonly<Record<string, unknown>>,
): string {
  const detail = LABEL_FIELDS.map(field => input[field]).find(
    (value): value is string => typeof value === 'string' && value !== '',
  )
  const label = detail === undefined ? name : `${name} ${detail}`
  const [line = ''] = label.split('\n')
  return line.length > LABEL_LENGTH
    ? `${line.slice(0, LABEL_LENGTH - 1)}…`
    : line
}

export function withToolState(
  rows: readonly Row[],
  id: string,
  state: ToolState,
): readonly Row[] {
  return rows.map(row =>
    row.kind === 'tool' && row.id === id ? { ...row, state } : row,
  )
}

function quotedOf(text: string): string {
  return text
    .trimEnd()
    .split('\n')
    .map(line => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}

export function sideTurnsOf(rows: readonly Row[]): readonly SideTurn[] {
  const turns: { question: string; answers: string[] }[] = []
  for (const row of rows) {
    if (row.kind === 'you') {
      turns.push({ question: row.text, answers: [] })
    } else if (row.kind === 'answer') {
      turns.at(-1)?.answers.push(row.text)
    }
  }
  return turns
    .filter(turn => turn.answers.length > 0)
    .map(turn => ({
      question: turn.question,
      answer: turn.answers.join('\n\n'),
    }))
}

export function handBackAboutOf(
  quote: string,
  lastAnswer: string | undefined,
): About {
  const text = quote.trim()
  if (text === '') {
    return { kind: 'none' }
  }
  return text === lastAnswer?.trim()
    ? { kind: 'last answer' }
    : { kind: 'text', text }
}

function aboutPartOf(about: About): readonly string[] {
  if (about.kind === 'none') {
    return []
  }
  return about.kind === 'last answer'
    ? ['**About:** your last answer.']
    : [`**About:**\n${quotedOf(about.text)}`]
}

function framedOf(lead: string, parts: readonly string[]): string {
  return `${lead}\n\n${quotedOf(parts.join('\n\n'))}\n\n`
}

export function handBackOf(
  form: HandBackForm,
  about: About,
  turns: readonly SideTurn[],
): string {
  const sent = form === 'thread' ? turns : turns.slice(-1)
  return framedOf(THREAD_LEAD, [
    ...aboutPartOf(about),
    ...sent.flatMap(turn => [
      `**I asked:** ${turn.question}`,
      `**Side agent:** ${turn.answer}`,
    ]),
  ])
}

export function summaryHandBackOf(about: About, summary: string): string {
  return framedOf(SUMMARY_LEAD, [...aboutPartOf(about), summary])
}

export function reasonOf(error: unknown, plugin: string): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.startsWith(`${plugin}: `) ? text.slice(plugin.length + 2) : text
}

export function failureOf(result: ModelCompleteResult): string {
  if (result.isAnswered) {
    return 'The model answered.'
  }
  if (result.reason === 'api-error') {
    const status = result.status === null ? '' : ` ${String(result.status)}`
    return `The model call failed (API error${status}, ${result.error}).`
  }
  return result.reason === 'empty-reply'
    ? 'The model sent no answer.'
    : 'Stopped.'
}
