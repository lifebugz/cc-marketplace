import type { ToolCallResult } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import {
  A,
  C,
  LIST_TOOL,
  SCRATCH_CACHED,
  SCRATCH_LABEL,
  SELECT_TOOL,
  blocksOf,
  chrome,
  textOf,
} from './world'

const UNLISTED = 'dddddddd-0000-4000-8000-000000000004'
const FAILURE = 'The browser did not answer.'
const FAILED: ToolCallResult = {
  result: [{ type: 'text', text: FAILURE }],
  text: FAILURE,
  isError: true,
}
const LIST_FIRST = expect.stringContaining(
  'Call list_connected_browsers, then try again.',
)

describe('Claude’s own select_browser', () => {
  test('its result names the label of the browser it selected', async ($, on) => {
    chrome(on, { seed: { devices: SCRATCH_CACHED } })

    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: C })
    const text = `Selected browser "${SCRATCH_LABEL}".`

    expect(textOf(blocksOf(result)[0])).toBe(text)
    expect(result.text).toBe(text)
  })

  test('a failed one goes to Claude untouched', async ($, on) => {
    chrome(on, { selectAnswer: FAILED })

    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: A })

    expect(result).toMatchObject({ isError: true, text: FAILURE })
  })

  test('a browser the list does not show is blocked', async ($, on) => {
    const { toolCalls } = chrome(on)

    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: UNLISTED })

    expect(result.deny).toEqual(LIST_FIRST)
    expect(toolCalls).toEqual([])
  })

  test('with no list to read, the switch is blocked', async ($, on) => {
    const { toolCalls } = chrome(on, { failing: ['bridge'] })

    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: A })

    expect(result.deny).toEqual(LIST_FIRST)
    expect(toolCalls).toEqual([])
  })
})

describe('when the mod cannot list the browsers itself', () => {
  test('a switch is labelled from the list Claude last got', async ($, on) => {
    chrome(on, { failing: ['bridge'], seed: { devices: SCRATCH_CACHED } })

    await $.tool.call({ tool: LIST_TOOL })
    const result = await $.tool.call({ tool: SELECT_TOOL, deviceId: C })

    expect(result.text).toBe(`Selected browser "${SCRATCH_LABEL}".`)
  })
})
