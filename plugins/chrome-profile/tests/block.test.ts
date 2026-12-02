import type { ToolCallResult } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import type { Source } from './world'
import {
  A,
  B,
  C,
  LABELS,
  LIST,
  LIST_TOOL,
  NAVIGATE_TOOL,
  SELECT_TOOL,
  SWITCH_TOOL,
  chrome,
  listInUse,
} from './world'

const URL = 'https://example.com'
const AGENT = 'a1'
const ALLOWED = `Use select_browser with a browser on this computer: "${LABELS[0] ?? ''}" (deviceId ${A}).`
const LIST_FIRST =
  'chrome-profile blocked this call: it could not check which browser the call goes to. Call list_connected_browsers, then try again.'
const NOT_FOUND_HERE =
  'Browser 1 (profile unknown) · a macOS computer [blocked]'
const FOUND_DESPITE: readonly Source[] = [
  'localState',
  'listing',
  'preferences',
  'extensions',
  'scutil',
  'store',
]
const SOURCES: readonly Source[] = [...FOUND_DESPITE, 'leveldb', 'bridge']
const FAILURES: readonly (readonly [string, readonly Source[]])[] = [
  ['no source fails', []],
  ...SOURCES.map((source): readonly [string, readonly Source[]] => [
    `${source} fails`,
    [source],
  ]),
  ['every source fails', SOURCES],
]
const DESKTOP_HERE: ToolCallResult = {
  result: [
    {
      type: 'text',
      text: JSON.stringify([
        { ...LIST[0], inUse: false },
        LIST[1],
        { ...LIST[2], onThisComputer: true, inUse: true },
      ]),
    },
  ],
  text: '',
}

function refusal(label: string, instead = ALLOWED): string {
  return `chrome-profile blocked this call: "${label}" is not known to run on this computer, and only browsers on this computer may be used. ${instead}`
}

describe('a browser not known to run on this computer is blocked', () => {
  test('a switch to one on another computer is refused before it runs, naming the browsers allowed instead', async ($, on) => {
    const { toolCalls } = chrome(on)

    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: B })

    expect(result.deny).toBe(refusal(LABELS[1] ?? ''))
    expect(toolCalls).toEqual([])
  })

  test('so is a switch to a Mac the mod cannot find on this computer', async ($, on) => {
    chrome(on)

    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: C })

    expect(result.deny).toBe(refusal(LABELS[2] ?? ''))
  })

  test('so is a subagent’s switch', async ($, on) => {
    chrome(on)

    const result = await $.tool.call({
      tool: SELECT_TOOL,
      deviceId: B,
      agentId: AGENT,
    })

    expect(result.deny).toBe(refusal(LABELS[1] ?? ''))
  })

  test('while one is in use, a browser action is refused before it runs', async ($, on) => {
    const { toolCalls } = chrome(on, { listAnswer: listInUse(B) })

    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(result.deny).toBe(refusal(LABELS[1] ?? ''))
    expect(toolCalls).toEqual([])
  })

  test('listing and switch_browser still go through, so Claude can move off it', async ($, on) => {
    const { toolCalls } = chrome(on, { listAnswer: listInUse(B) })

    const listed = await $.tool.call({ tool: LIST_TOOL })
    const switched = await $.tool.call({ tool: SWITCH_TOOL })

    expect(listed.deny).toBeUndefined()
    expect(switched.deny).toBeUndefined()
    expect(toolCalls).toEqual([LIST_TOOL, SWITCH_TOOL])
  })

  test('with no browser known to run here, the refusal says so', async ($, on) => {
    chrome(on, { failing: ['leveldb'] })

    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(result.deny).toBe(
      refusal(
        NOT_FOUND_HERE,
        'No connected browser is known to run on this computer.',
      ),
    )
  })
})

describe('another plugin’s browser calls are checked too', () => {
  test(
    'its action on a blocked browser is refused, and its switch to one',
    {
      plugins: [
        {
          name: 'other',
          register: (on): void => {
            on('command.run', { command: 'browse' }, async $ => {
              const acted = await $.tool.call({
                tool: 'mcp__claude-in-chrome__navigate',
                url: 'https://example.com',
              })
              const switched = await $.tool.call({
                tool: 'mcp__claude-in-chrome__select_browser',
                deviceId: 'cccccccc-0000-4000-8000-000000000003',
              })
              return {
                text: `${acted.deny ?? 'ran'} | ${switched.deny ?? 'ran'}`,
              }
            })
          },
        },
      ],
    },
    async ($, on) => {
      const { toolCalls } = chrome(on, { listAnswer: listInUse(B) })

      const answer = await $.command.run({
        command: 'browse',
        args: '',
        origin: { kind: 'composer' },
        presentation: { isFullscreen: true, columns: 120 },
      })

      expect(answer.text).toBe(
        `${refusal(LABELS[1] ?? '')} | ${refusal(LABELS[2] ?? '')}`,
      )
      expect(toolCalls).toEqual([])
    },
  )
})

describe('a browser on this computer is not blocked', () => {
  test('its actions and a switch to it go through', async ($, on) => {
    const { toolCalls } = chrome(on)

    const acted = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })
    const switched = await $.tool.call({ tool: SELECT_TOOL, deviceId: A })

    expect(acted.deny).toBeUndefined()
    expect(switched.deny).toBeUndefined()
    expect(toolCalls).toEqual([NAVIGATE_TOOL, SELECT_TOOL])
  })

  test('one that Desktop says runs here goes through, though the files do not show it', async ($, on) => {
    const { toolCalls } = chrome(on, { listAnswer: DESKTOP_HERE })

    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(result.deny).toBeUndefined()
    expect(toolCalls).toEqual([NAVIGATE_TOOL])
  })

  test('with no browser in use, the call goes on to Claude in Chrome', async ($, on) => {
    const { toolCalls } = chrome(on, { listAnswer: listInUse() })

    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(result.deny).toBeUndefined()
    expect(toolCalls).toEqual([NAVIGATE_TOOL])
  })
})

describe('when the mod cannot check, it blocks', () => {
  test('a list that fails blocks the action, until Claude lists the browsers', async ($, on) => {
    const { toolCalls } = chrome(on, { failing: ['bridge'] })

    const blocked = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })
    await $.tool.call({ tool: LIST_TOOL })
    const after = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(blocked.deny).toBe(LIST_FIRST)
    expect(after.deny).toBeUndefined()
    expect(toolCalls).toEqual([LIST_TOOL, NAVIGATE_TOOL])
  })

  test('after switch_browser, the list Claude got before no longer counts', async ($, on) => {
    const { toolCalls } = chrome(on, { failing: ['bridge'] })

    await $.tool.call({ tool: LIST_TOOL })
    await $.tool.call({ tool: SWITCH_TOOL })
    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(result.deny).toBe(LIST_FIRST)
    expect(toolCalls).toEqual([LIST_TOOL, SWITCH_TOOL])
  })

  test('a list that takes 5 seconds or more blocks the action', async ($, on) => {
    const { toolCalls, clock } = chrome(on, { listDelayMs: 6000 })

    const pending = $.tool.call({ tool: NAVIGATE_TOOL, url: URL })
    await clock.settle()
    await clock.advance(6000)
    const result = await pending

    expect(result.deny).toBe(LIST_FIRST)
    expect(toolCalls).toEqual([])
  })

  test('a list just under 5 seconds lets the action go through', async ($, on) => {
    const { toolCalls, clock } = chrome(on, { listDelayMs: 4900 })

    const pending = $.tool.call({ tool: NAVIGATE_TOOL, url: URL })
    await clock.settle()
    await clock.advance(4900)
    const result = await pending

    expect(result.deny).toBeUndefined()
    expect(toolCalls).toEqual([NAVIGATE_TOOL])
  })
})

describe('a source that fails', () => {
  for (const source of FOUND_DESPITE) {
    test(`${source} refused: the browser here still works`, async ($, on) => {
      chrome(on, { failing: [source] })

      const acted = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })
      const switched = await $.tool.call({ tool: SELECT_TOOL, deviceId: A })

      expect(acted.deny).toBeUndefined()
      expect(switched.deny).toBeUndefined()
    })
  }

  for (const [what, failing] of FAILURES) {
    test(`${what}: Claude’s list and the prompt still go through`, async ($, on) => {
      chrome(on, { failing })

      const listed = await $.tool.call({ tool: LIST_TOOL })
      const prompt = await $.prompt.submit({
        text: 'one',
        wait: false,
        origin: { kind: 'composer' },
      })

      expect(listed.deny).toBeUndefined()
      expect(prompt.drop).toBeUndefined()
    })
  }
})
