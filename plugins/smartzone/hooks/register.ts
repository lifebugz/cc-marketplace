import type { EngineInterface, PluginOptions, Register } from 'claude-code'

const DEFAULT_TOKEN_LIMIT = 150_000
const HANDOFF_COMMAND = 'handoff'
const HANDOFF_PURPOSE =
  'Continue this same work in a fresh session after /clear.'
const TOAST_MS = 10_000

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'handoff'; readonly path: string }
  | { readonly kind: 'clear'; readonly path: string; readonly content: string }

const IDLE: Phase = { kind: 'idle' }

let phase: Phase = IDLE

function tokenLimitOf(options: PluginOptions): number {
  const limit = options['tokenLimit']
  return typeof limit === 'number' ? limit : DEFAULT_TOKEN_LIMIT
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stop($: EngineInterface, why: string): void {
  phase = IDLE
  $.ui.toast(`smartzone stopped: ${why}`, { timeoutMs: TOAST_MS })
}

function handoffArgsOf(path: string): string {
  return `${HANDOFF_PURPOSE} Save the document to exactly this path: ${path}`
}

async function privateFolderOf($: EngineInterface): Promise<string> {
  const tmpdir = await $.env.get('TMPDIR')
  const parent = (
    tmpdir === undefined || tmpdir === '' ? '/tmp' : tmpdir
  ).replace(/\/+$/, '')
  const made = await $.process.run([
    'mktemp',
    '-d',
    `${parent}/smartzone.XXXXXXXX`,
  ])
  if (made.exitCode !== 0) {
    throw new Error(made.stderr.trim())
  }
  return made.stdout.trim()
}

async function handoffPathOf($: EngineInterface): Promise<string> {
  const folder = await privateFolderOf($)
  const stamp = new Date(await $.clock.now())
    .toISOString()
    .replace(/[:.]/g, '-')
  return `${folder}/handoff-${stamp}.md`
}

function firstPromptOf(path: string, content: string): string {
  return `Handoff from the previous session (saved at ${path}):\n\n${content}`
}

async function startHandoff(
  $: EngineInterface,
  tokens: number,
  limit: number,
): Promise<void> {
  const commands = await $.command.list()
  if (!commands.some(command => command.name === HANDOFF_COMMAND)) {
    stop($, `no /${HANDOFF_COMMAND} command in this session.`)
    return
  }
  let path: string
  try {
    path = await handoffPathOf($)
  } catch (error) {
    stop(
      $,
      `could not make a private folder for the handoff (${reasonOf(error)}).`,
    )
    return
  }
  phase = { kind: 'handoff', path }
  $.ui.toast(
    `Context at ${tokens.toLocaleString('en-US')} tokens, past ${limit.toLocaleString('en-US')}: running /${HANDOFF_COMMAND}, then /clear.`,
    { timeoutMs: TOAST_MS },
  )
  try {
    await $.command.run({ command: HANDOFF_COMMAND, args: handoffArgsOf(path) })
  } catch (error) {
    stop($, `/${HANDOFF_COMMAND} did not run (${reasonOf(error)}).`)
  }
}

async function readHandoff($: EngineInterface, path: string): Promise<void> {
  let content: string
  try {
    const { kind, isLink } = await $.fs.stat(path)
    if (isLink || kind !== 'file') {
      stop($, `${path} is not a plain file, so it was not read.`)
      return
    }
    content = await $.fs.read(path)
  } catch (error) {
    stop(
      $,
      `/${HANDOFF_COMMAND} left no readable file at ${path} (${reasonOf(error)}).`,
    )
    return
  }
  if (content.trim() === '') {
    stop($, `${path} is empty.`)
    return
  }
  phase = { kind: 'clear', path, content }
  $.clock.after(0, () => {
    void clear($)
  })
}

async function clear($: EngineInterface): Promise<void> {
  try {
    await $.command.run({ command: 'clear' })
  } catch (error) {
    stop($, `/clear did not run (${reasonOf(error)}).`)
  }
}

async function submitHandoff(
  $: EngineInterface,
  path: string,
  content: string,
): Promise<void> {
  phase = IDLE
  const result = await $.prompt.submit({
    text: firstPromptOf(path, content),
    asUser: true,
  })
  if (result.drop !== undefined) {
    $.ui.toast(
      `smartzone: the handoff was not sent (${result.drop}). It is in ${path}.`,
      { timeoutMs: TOAST_MS },
    )
    return
  }
  $.ui.toast(`Fresh session started from the handoff in ${path}.`, {
    timeoutMs: TOAST_MS,
  })
}

async function onMainTurnEnd(
  $: EngineInterface,
  isAnswered: boolean,
  limit: number,
): Promise<void> {
  if (phase.kind === 'handoff') {
    const { path } = phase
    if (isAnswered) {
      await readHandoff($, path)
    } else {
      stop($, `/${HANDOFF_COMMAND} did not finish.`)
    }
    return
  }
  if (phase.kind !== 'idle' || !isAnswered) {
    return
  }
  const { tokens } = (await $.session.usage()).context
  if (tokens === undefined || tokens < limit) {
    return
  }
  $.clock.after(0, () => {
    void startHandoff($, tokens, limit)
  })
}

export const register: Register = (on, options) => {
  const limit = tokenLimitOf(options)

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      await onMainTurnEnd($, e.reason === 'answer', limit)
    }
    return result
  })

  on('session.end', async ($, e, next) => {
    const result = await next(e)
    if (e.reason === 'clear' && phase.kind === 'clear') {
      const { path, content } = phase
      $.clock.after(0, () => {
        void submitHandoff($, path, content)
      })
    }
    return result
  })
}
