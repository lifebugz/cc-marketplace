import type {
  ExtraEnv,
  HttpResponse,
  RunResult,
  System,
} from '../src/system.js'

export interface RunCall {
  readonly command: string
  readonly args: readonly string[]
  readonly env: ExtraEnv
}

export interface FakeSystem {
  readonly system: System
  readonly gets: readonly string[]
  readonly headersSent: readonly Readonly<Record<string, string>>[]
  readonly runs: readonly RunCall[]
}

export interface FakeScript {
  readonly responses?: Readonly<Record<string, HttpResponse>>
  readonly run?: (call: RunCall) => RunResult
  readonly directories?: readonly string[]
}

export const NOW_MS = Date.parse('2026-12-01T05:00:00Z')

export function ok(stdout: string): RunResult {
  return { code: 0, stdout, stderr: '' }
}

function tokenOnly(call: RunCall): RunResult {
  if (call.command === 'gcloud') {
    return ok('test-token\n')
  }
  return { code: 127, stdout: '', stderr: `no fake for ${call.command}` }
}

export function fakeSystem(script: FakeScript = {}): FakeSystem {
  const gets: string[] = []
  const headersSent: Readonly<Record<string, string>>[] = []
  const runs: RunCall[] = []
  const system: System = {
    get: async (url, headers) => {
      gets.push(url)
      headersSent.push(headers)
      return Promise.resolve(
        script.responses?.[url] ?? { status: 404, body: `no fake for ${url}` },
      )
    },
    run: async (command, args, env) => {
      const call = { command, args, env }
      runs.push(call)
      return Promise.resolve((script.run ?? tokenOnly)(call))
    },
    isDirectory: async path =>
      Promise.resolve(script.directories?.includes(path) ?? false),
    nowMs: () => NOW_MS,
  }
  return { system, gets, headersSent, runs }
}
