import type {
  ModelForkResult,
  On,
  RenderSurface,
  SessionPromptCache,
  TurnUsage,
} from 'claude-code'
import type { MockClock } from 'claude-code/testing'
import { mock } from 'claude-code/testing'

export const MINUTE = 60 * 1000
export const HOUR = 60 * MINUTE
export const START = Date.UTC(2026, 10, 20, 12)
export const MODEL = 'claude-opus-5-6'
export const SESSION = 'session-one'
export const PREFIX = 100_000
export const TRANSCRIPT = '/sessions/session-one.jsonl'

export interface Stage {
  readonly isClockByHand?: boolean
  readonly hasNoMenu?: boolean
  readonly slowLedgerMs?: number
  readonly slowForkMs?: number
  readonly surfaces?: readonly RenderSurface[]
  readonly root?: string
  readonly hasNoTranscript?: boolean
  readonly hasNoGrep?: boolean
  readonly store?: Readonly<Record<string, unknown>>
  readonly env?: Readonly<Record<string, string>>
  readonly settings?: Readonly<Record<string, unknown>>
  readonly othersWrite?: Readonly<Record<string, unknown>>
  readonly deniedWrites?: readonly string[]
  readonly pricePage?: string
}

export interface HandClock {
  now: number
  readonly periods: (() => void)[]
  readonly tick: (at: number) => Promise<void>
}

export interface World {
  readonly clock: MockClock | null
  readonly hand: HandClock
  readonly nextStatus: () => Promise<string | undefined>
  readonly statuses: (string | undefined)[]
  readonly prompts: string[]
  readonly titleRows: string[]
  readonly commands: (readonly string[])[]
  readonly files: Map<string, string>
  readonly stored: Map<string, unknown>
  readonly replies: ModelForkResult[]
  readonly toasts: string[]
  readonly fetched: string[]
  readonly barToasts: { readonly text: string; readonly key: string }[]
  readonly opened: string[]
  readonly closed: string[]
  readonly configured: { key: string; value: unknown }[]
  readonly state: {
    usage: TurnUsage | null
    costUsd: number
    promptCache: SessionPromptCache | null
  }
}

export function turnUsage(fields: Partial<TurnUsage> = {}): TurnUsage {
  return {
    input_tokens: 2,
    output_tokens: 100,
    cache_read_input_tokens: PREFIX - 1000,
    cache_creation_input_tokens: 1000,
    ephemeral_5m_input_tokens: 0,
    ephemeral_1h_input_tokens: 1000,
    model: MODEL,
    ...fields,
  }
}

export function warmReply(read = PREFIX): ModelForkResult {
  return {
    isAnswered: true,
    text: 'ok',
    usage: {
      input_tokens: 49,
      output_tokens: 4,
      cache_read_input_tokens: read,
      cache_creation_input_tokens: 100,
    },
  }
}

export function world(on: On, stage: Stage = {}): World {
  const askers: (() => void)[] = []
  const hand: HandClock = {
    now: START,
    periods: [],
    tick: async at => {
      hand.now = at
      const asked = new Promise<void>(resolve => {
        askers.push(resolve)
      })
      hand.periods.shift()?.()
      await asked
    },
  }
  const watchers: ((text: string | undefined) => void)[] = []
  const seen: World = {
    clock: stage.isClockByHand === true ? null : mock.clock(on, { now: START }),
    hand,
    nextStatus: async () =>
      new Promise(resolve => {
        watchers.push(resolve)
      }),
    statuses: [],
    prompts: [],
    titleRows: [],
    commands: [],
    files: new Map(),
    stored: new Map(Object.entries(stage.store ?? {})),
    replies: [],
    toasts: [],
    fetched: [],
    barToasts: [],
    opened: [],
    closed: [],
    configured: [],
    state: { usage: turnUsage(), costUsd: 1, promptCache: null },
  }
  if (stage.isClockByHand === true) {
    on('clock.now', () => ({ value: hand.now }))
    on('clock.every', async () => {
      await new Promise<void>(resolve => {
        hand.periods.push(resolve)
        askers.shift()?.()
      })
      return { value: undefined }
    })
  }
  mock.env(on, stage.env ?? {})
  const versions = new Map<string, number>()
  let writes = 0
  const versionOf = (key: string): number => versions.get(key) ?? 0
  const wrote = (key: string): number => {
    writes += 1
    versions.set(key, writes)
    return writes
  }
  for (const key of seen.stored.keys()) {
    wrote(key)
  }
  const raced = new Set<string>()
  const otherSessionFirst = (key: string): void => {
    const others = stage.othersWrite ?? {}
    if (raced.has(key) || !Object.hasOwn(others, key)) {
      return
    }
    raced.add(key)
    const value = others[key]
    if (value === undefined) {
      seen.stored.delete(key)
      versions.delete(key)
      return
    }
    seen.stored.set(key, value)
    wrote(key)
  }
  on('store.get', (_$, e) => ({
    value: seen.stored.get(e.key),
    ...(e.isVersioned === true ? { version: versionOf(e.key) } : {}),
  }))
  on('store.set', (_$, e) => {
    if (stage.deniedWrites?.includes(e.key) === true) {
      return { deny: 'the disk is full' }
    }
    if (e.ifVersion !== undefined) {
      otherSessionFirst(e.key)
    }
    if (e.ifVersion !== undefined && e.ifVersion !== versionOf(e.key)) {
      return { value: { isSet: false, version: versionOf(e.key) } }
    }
    seen.stored.set(e.key, JSON.parse(JSON.stringify(e.value)))
    const version = wrote(e.key)
    return {
      value: e.ifVersion === undefined ? undefined : { isSet: true, version },
    }
  })
  on('store.delete', (_$, e) => {
    if (e.ifVersion !== undefined) {
      otherSessionFirst(e.key)
    }
    if (e.ifVersion !== undefined && e.ifVersion !== versionOf(e.key)) {
      return { value: { isDeleted: false, version: versionOf(e.key) } }
    }
    seen.stored.delete(e.key)
    versions.delete(e.key)
    return {
      value:
        e.ifVersion === undefined ? undefined : { isDeleted: true, version: 0 },
    }
  })
  on('store.keys', () => ({ value: [...seen.stored.keys()] }))
  on('http.fetch', (_$, e) => {
    seen.fetched.push(e.url)
    const text = stage.pricePage
    return {
      value: {
        status: text === undefined ? 503 : 200,
        ok: text !== undefined,
        headers: {},
        text: text ?? '',
      },
    }
  })
  on('session.id', () => ({ value: SESSION }))
  on('session.root', () => ({ value: stage.root ?? '/work/shop' }))
  on('session.info', () => ({
    value: { transcriptPath: stage.hasNoTranscript === true ? '' : TRANSCRIPT },
  }))
  on('process.run', (_$, e) => {
    seen.commands.push(e.argv)
    if (stage.hasNoGrep === true) {
      return { deny: 'failed to start: ENOENT' }
    }
    return {
      value: {
        exitCode: seen.titleRows.length === 0 ? 1 : 0,
        stdout: seen.titleRows.join('\n'),
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('session.surfaces', () => ({ value: stage.surfaces ?? ['terminal'] }))
  on('session.usage', async () => {
    if (stage.slowLedgerMs !== undefined && seen.prompts.length > 0) {
      await seen.clock?.sleep(stage.slowLedgerMs)
    }
    return {
      value: {
        startedAt: START,
        context: { window: 1_000_000 },
        rateLimits: [],
        cost: { usd: seen.state.costUsd },
        ...(seen.state.promptCache === null
          ? {}
          : { promptCache: seen.state.promptCache }),
      },
    }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.attach', (_$, e) => ({ clientId: e.clientId }))
  on('settings.read', () => ({ value: stage.settings ?? {} }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.write', (_$, e) => {
    seen.files.set(e.path, e.text)
    return { value: undefined }
  })
  on('ui.status', (_$, e) => {
    seen.statuses.push(e.text)
    for (const watcher of watchers.splice(0)) {
      watcher(e.text)
    }
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    if (e.place === 'bar' && e.key !== undefined) {
      seen.barToasts.push({ text: e.text, key: e.key })
    }
    return { value: undefined }
  })
  on('ui.open', (_$, e) => {
    seen.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_$, e) => {
    seen.closed.push(e.id)
    return { value: undefined }
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('config.set', (_$, e) => {
    seen.configured.push({ key: e.key, value: e.value })
    return stage.hasNoMenu === true
      ? { deny: `no /config row with key ${e.key}` }
      : { value: e.value }
  })
  on('model.fork', async (_$, e) => {
    seen.prompts.push(e.prompt)
    if (stage.slowForkMs !== undefined) {
      await seen.clock?.sleep(stage.slowForkMs)
    }
    const reply = seen.replies.shift() ?? warmReply()
    seen.state.costUsd += 0.02
    return { value: reply }
  })
  on('turn.step', async function* (_$, e) {
    yield await Promise.resolve({ kind: 'text', index: 0, text: 'ok' } as const)
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'ok',
      toolUses: [],
      stopReason: 'end_turn',
      usage: seen.state.usage,
    }
  })
  on('turn.complete', () => ({ text: '' }))
  return seen
}
