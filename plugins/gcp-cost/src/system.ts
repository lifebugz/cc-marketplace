import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'

export interface HttpResponse {
  readonly status: number
  readonly body: string
}

export interface RunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type ExtraEnv = Readonly<Record<string, string>>

export interface System {
  readonly get: (
    url: string,
    headers: Readonly<Record<string, string>>,
  ) => Promise<HttpResponse>
  readonly run: (
    command: string,
    args: readonly string[],
    env: ExtraEnv,
  ) => Promise<RunResult>
  readonly isDirectory: (path: string) => Promise<boolean>
  readonly nowMs: () => number
}

const CHILD_TIMEOUT_MS = 120_000
const ERROR_LINE = /^(ERROR|Error)\b/

export function outputOf(command: string, result: RunResult): string {
  if (result.code === 0) {
    return result.stdout
  }
  const text = result.stdout.trim() === '' ? result.stderr : result.stdout
  const lines = text.trim().split('\n')
  const first = lines.findIndex(line => ERROR_LINE.test(line))
  const message = (first === -1 ? lines : lines.slice(first)).join('\n').trim()
  throw new Error(
    `${command} failed with exit code ${String(result.code)}: ${message}`,
  )
}

async function get(
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<HttpResponse> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(CHILD_TIMEOUT_MS),
  })
  return { status: response.status, body: await response.text() }
}

async function run(
  command: string,
  args: readonly string[],
  env: ExtraEnv,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: CHILD_TIMEOUT_MS,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', error => {
      reject(
        new Error(
          `Could not start ${command} (${error.message}). Install it and put it on PATH.`,
        ),
      )
    })
    child.on('close', (code, signal) => {
      if (code === null) {
        reject(
          new Error(
            `${command} was stopped by ${signal ?? 'a signal'}, after at most ${String(CHILD_TIMEOUT_MS / 1000)} s.`,
          ),
        )
        return
      }
      resolve({ code, stdout, stderr })
    })
  })
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return false
    }
    throw error
  }
}

export const realSystem: System = {
  get,
  run,
  isDirectory,
  nowMs: () => Date.now(),
}
