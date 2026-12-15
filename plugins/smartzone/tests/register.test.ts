import type { On } from 'claude-code'
import type { Engine, MockClock } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

const LIMIT = 150_000
const NOW = Date.UTC(2026, 11, 15, 9)
const TMPDIR = '/var/folders/xy/T/'
const FOLDER = '/var/folders/xy/T/smartzone.Ab3dEf9h'
const PATH = `${FOLDER}/handoff-2026-12-15T09-00-00-000Z.md`
const HANDOFF_TEXT = '# Handoff\n\nThe login page times out. Fix it next.'
const SESSION = 'session-1'
const REFUSED = { deny: 'refused in this test' }

interface Stage {
  readonly tokens?: number
  readonly hasHandoff?: boolean
  readonly fileText?: string
  readonly tmpdir?: string
  readonly isLink?: boolean
  readonly mktempFails?: boolean
}

interface Seen {
  readonly commands: string[]
  readonly handoffArgs: string[]
  readonly paths: string[]
  readonly mktemps: (readonly string[])[]
  readonly prompts: string[]
  readonly asUser: (true | undefined)[]
  readonly toasts: string[]
  readonly clock: MockClock
}

function engine(on: On, stage: Stage = {}): Seen {
  const seen: Seen = {
    commands: [],
    handoffArgs: [],
    paths: [],
    mktemps: [],
    prompts: [],
    asUser: [],
    toasts: [],
    clock: mock.clock(on, { now: NOW }),
  }
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 1_000_000, tokens: stage.tokens ?? LIMIT },
      rateLimits: [],
      cost: { usd: 0 },
    },
  }))
  on('env.get', (_$, e) => ({
    value: e.name === 'TMPDIR' ? (stage.tmpdir ?? TMPDIR) : undefined,
  }))
  on('process.run', (_$, e) => {
    seen.mktemps.push(e.argv)
    return {
      value: {
        exitCode: stage.mktempFails === true ? 1 : 0,
        stdout: stage.mktempFails === true ? '' : `${FOLDER}\n`,
        stderr: stage.mktempFails === true ? 'mktemp: Permission denied' : '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('command.list', () => ({
    value:
      stage.hasHandoff === false
        ? []
        : [
            {
              name: 'handoff',
              description: 'Write a handoff document',
              source: 'user',
            },
          ],
  }))
  on('command.run', (_$, e) => {
    seen.commands.push(e.command)
    if (e.command === 'handoff') {
      seen.handoffArgs.push(e.args)
      seen.paths.push(e.args.slice(e.args.lastIndexOf(' ') + 1))
    }
    return {}
  })
  const isWritten = (path: string): boolean =>
    path === seen.paths.at(-1) && stage.fileText !== undefined
  on('fs.stat', (_$, e) =>
    isWritten(e.path)
      ? {
          value: {
            kind: 'file',
            size: 1,
            mtimeMs: NOW,
            isLink: stage.isLink === true,
          },
        }
      : REFUSED,
  )
  on('fs.read', (_$, e) =>
    isWritten(e.path) ? { value: stage.fileText ?? '' } : REFUSED,
  )
  on('prompt.submit', (_$, e) => {
    seen.prompts.push(e.text)
    seen.asUser.push(e.origin.kind === 'plugin' ? e.origin.asUser : undefined)
    return { text: e.text }
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('turn.complete', () => ({ text: '' }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  return seen
}

let turns = 0

async function endTurn(
  $: Engine,
  ending: { readonly agentId?: string; readonly aborted?: boolean } = {},
): Promise<void> {
  turns += 1
  const isAborted = ending.aborted === true
  await $.turn.complete({
    turnId: `turn-${String(turns)}`,
    answer: 'ok',
    durationMs: 1000,
    isAborted,
    reason: isAborted ? 'aborted' : 'answer',
    ...(ending.agentId === undefined ? {} : { agentId: ending.agentId }),
  })
}

async function clearSession($: Engine): Promise<void> {
  await $.session.end({
    reason: 'clear',
    sessionId: SESSION,
    resume: { id: SESSION },
  })
}

async function endTurnAndWait($: Engine, clock: MockClock): Promise<void> {
  await endTurn($)
  await clock.advance(0)
}

async function crossAndHandOff($: Engine, clock: MockClock): Promise<void> {
  await endTurnAndWait($, clock)
  await endTurnAndWait($, clock)
}

describe('past the limit', () => {
  test('runs /handoff, then /clear, then sends the file as the first prompt', async ($, on) => {
    const seen = engine(on, { fileText: HANDOFF_TEXT })

    await crossAndHandOff($, seen.clock)
    const commandsBeforeClear = [...seen.commands]
    await clearSession($)
    await seen.clock.advance(0)
    const path = seen.paths[0] ?? ''

    expect(commandsBeforeClear).toEqual(['handoff', 'clear'])
    expect(seen.prompts).toEqual([
      `Handoff from the previous session (saved at ${path}):\n\n${HANDOFF_TEXT}`,
    ])
    expect(seen.asUser).toEqual([true])
    expect(seen.toasts.at(-1)).toBe(
      `Fresh session started from the handoff in ${path}.`,
    )
  })

  test('tells /handoff its purpose and a file in a private folder in $TMPDIR', async ($, on) => {
    const seen = engine(on)

    await endTurnAndWait($, seen.clock)

    expect(seen.mktemps).toEqual([
      ['mktemp', '-d', '/var/folders/xy/T/smartzone.XXXXXXXX'],
    ])
    expect(seen.handoffArgs).toEqual([
      `Continue this same work in a fresh session after /clear. Save the document to exactly this path: ${PATH}`,
    ])
  })

  test('writes to /tmp when TMPDIR is unset', async ($, on) => {
    const seen = engine(on, { tmpdir: '' })

    await endTurnAndWait($, seen.clock)

    expect(seen.mktemps).toEqual([['mktemp', '-d', '/tmp/smartzone.XXXXXXXX']])
  })

  test('runs again once the fresh session passes the limit too', async ($, on) => {
    const seen = engine(on, { fileText: HANDOFF_TEXT })

    await crossAndHandOff($, seen.clock)
    await clearSession($)
    await seen.clock.advance(0)
    await crossAndHandOff($, seen.clock)

    expect(seen.commands).toEqual(['handoff', 'clear', 'handoff', 'clear'])
    expect(seen.mktemps).toHaveLength(2)
  })

  test(
    'reads the limit from the settings',
    { options: { tokenLimit: 20_000 } },
    async ($, on) => {
      const seen = engine(on, { tokens: 20_000 })

      await endTurnAndWait($, seen.clock)

      expect(seen.commands).toEqual(['handoff'])
    },
  )
})

describe('does nothing', () => {
  test('under the limit', async ($, on) => {
    const seen = engine(on, { tokens: LIMIT - 1 })

    await endTurnAndWait($, seen.clock)

    expect(seen.commands).toEqual([])
  })

  test("when a subagent's turn ends past the limit", async ($, on) => {
    const seen = engine(on)

    await endTurn($, { agentId: 'agent-1' })
    await seen.clock.advance(0)

    expect(seen.commands).toEqual([])
  })

  test('when the turn was stopped', async ($, on) => {
    const seen = engine(on)

    await endTurn($, { aborted: true })
    await seen.clock.advance(0)

    expect(seen.commands).toEqual([])
  })

  test('on a /clear it did not start', async ($, on) => {
    const seen = engine(on, { fileText: HANDOFF_TEXT })

    await clearSession($)
    await seen.clock.advance(0)

    expect(seen.prompts).toEqual([])
  })
})

describe('stops before /clear', () => {
  test('when no private folder can be made', async ($, on) => {
    const seen = engine(on, { mktempFails: true })

    await endTurnAndWait($, seen.clock)

    expect(seen.commands).toEqual([])
    expect(seen.toasts).toEqual([
      'smartzone stopped: could not make a private folder for the handoff (mktemp: Permission denied).',
    ])
  })

  test('when there is no /handoff command', async ($, on) => {
    const seen = engine(on, { hasHandoff: false })

    await endTurnAndWait($, seen.clock)

    expect(seen.commands).toEqual([])
    expect(seen.toasts).toEqual([
      'smartzone stopped: no /handoff command in this session.',
    ])
  })

  test('when /handoff left no file at the path', async ($, on) => {
    const seen = engine(on)

    await crossAndHandOff($, seen.clock)

    expect(seen.commands).toEqual(['handoff'])
    expect(seen.toasts.at(-1)).toStartWith(
      `smartzone stopped: /handoff left no readable file at ${seen.paths[0] ?? ''} (`,
    )
  })

  test('when the file is empty', async ($, on) => {
    const seen = engine(on, { fileText: '  \n' })

    await crossAndHandOff($, seen.clock)

    expect(seen.commands).toEqual(['handoff'])
    expect(seen.toasts.at(-1)).toBe(
      `smartzone stopped: ${seen.paths[0] ?? ''} is empty.`,
    )
  })

  test('when the path is a symbolic link', async ($, on) => {
    const seen = engine(on, { fileText: HANDOFF_TEXT, isLink: true })

    await crossAndHandOff($, seen.clock)

    expect(seen.commands).toEqual(['handoff'])
    expect(seen.prompts).toEqual([])
    expect(seen.toasts.at(-1)).toBe(
      `smartzone stopped: ${seen.paths[0] ?? ''} is not a plain file, so it was not read.`,
    )
  })

  test('when /handoff was stopped', async ($, on) => {
    const seen = engine(on, { fileText: HANDOFF_TEXT })

    await endTurnAndWait($, seen.clock)
    await endTurn($, { aborted: true })
    await seen.clock.advance(0)

    expect(seen.commands).toEqual(['handoff'])
    expect(seen.toasts.at(-1)).toBe(
      'smartzone stopped: /handoff did not finish.',
    )
  })
})
