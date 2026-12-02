import { describe, expect, test } from 'claude-code/testing'

import { A, B, C, LABELS, NAVIGATE_TOOL, chrome, listInUse } from './world'

const URL = 'https://example.com'
const ASK =
  'Multiple Chrome browsers are connected to this account and none has been selected for this session. Before any browser action, you MUST call the AskUserQuestion tool with a question listing EVERY connected browser as a separate option (use the display name as the label, and include the deviceId in parentheses).'

function noneSelected(names: readonly [string, string, string]): string {
  return [
    ASK,
    '',
    'Connected browsers:',
    `1. "${names[0]}" (macOS) — deviceId: ${A}`,
    `2. "${names[1]}" (Windows) — deviceId: ${B}`,
    `3. "${names[2]}" (macOS) — deviceId: ${C}`,
  ].join('\n')
}

describe('a browser call refused because no browser is selected', () => {
  test('names each browser by its label', async ($, on) => {
    const error = noneSelected(['Office Mac', 'Browser 2', 'Office Mac'])
    const world = chrome(on, {
      listAnswer: listInUse(),
      navigateAnswer: { isError: true, result: `Error: ${error}`, text: error },
    })

    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    const relabelled = `Error: ${noneSelected([
      LABELS[0] ?? '',
      LABELS[1] ?? '',
      'Browser 3 (profile unknown) · Office Mac [blocked]',
    ])}`
    expect(result.result).toBe(relabelled)
    expect(result.text).toBe(relabelled)
    expect(world.mcpCalls).toEqual(['list_connected_browsers'])
  })

  test('an error that names no browser stays as it was', async ($, on) => {
    const answer = {
      isError: true,
      result: 'Error: tab 7 is closed',
      text: 'tab 7 is closed',
    } as const
    chrome(on, { navigateAnswer: answer })

    const result = await $.tool.call({ tool: NAVIGATE_TOOL, url: URL })

    expect(result.isError).toBe(true)
    expect(result.result).toBe(answer.result)
    expect(result.text).toBe(answer.text)
  })
})
