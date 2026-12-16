import { describe, expect, test } from 'claude-code/testing'

import type { Groups } from '../types'
import {
  isOn,
  refusalOf,
  scratchToolsOf,
  searchAnswerOf,
  serverOf,
  serversOf,
  summaryOf,
  toolNoteOf,
  toolsOn,
} from '../hooks/tools'

const DEFAULT_GROUPS: Groups = {
  files: true,
  web: true,
  shell: true,
  edit: false,
}

const SESSION_TOOLS = [
  'Agent',
  'Bash',
  'Edit',
  'LSP',
  'Read',
  'ToolSearch',
  'WebSearch',
  'Write',
  'mcp__bun-docs__search_bun',
  'mcp__claude-in-chrome__navigate',
]

describe('groups', () => {
  test('the default groups allow reading, the web and the shell, never edits', () => {
    expect(toolsOn(SESSION_TOOLS, DEFAULT_GROUPS, [])).toEqual([
      'Bash',
      'LSP',
      'Read',
      'WebSearch',
    ])
  })

  test('tools outside every group are never on', () => {
    const all: Groups = { files: true, web: true, shell: true, edit: true }

    expect(isOn('Agent', all, [])).toBe(false)
    expect(isOn('ToolSearch', all, [])).toBe(false)
    expect(isOn('AskUserQuestion', all, [])).toBe(false)
  })

  test('an MCP tool is on only when its server is', () => {
    expect(
      toolsOn(SESSION_TOOLS, DEFAULT_GROUPS, ['bun-docs']).filter(tool =>
        tool.startsWith('mcp__'),
      ),
    ).toEqual(['mcp__bun-docs__search_bun'])
  })

  test('servers are read from the tool names, once each, sorted', () => {
    expect(serverOf('mcp__claude-in-chrome__navigate')).toBe('claude-in-chrome')
    expect(serverOf('Read')).toBeUndefined()
    expect(
      serversOf(['mcp__zeta__a', 'mcp__bun-docs__search_bun', 'mcp__zeta__b']),
    ).toEqual(['bun-docs', 'zeta'])
  })
})

describe('refusals', () => {
  test('a tool that is off is refused, naming the tools that are on', () => {
    expect(
      refusalOf('whole', 'Edit', { file_path: '/a' }, ['Read', 'Bash']),
    ).toBe('Edit is off in this side chat. Tools on: Read, Bash.')
  })

  test('ToolSearch passes in whole conversation mode only', () => {
    expect(refusalOf('whole', 'ToolSearch', { query: 'x' }, [])).toBeUndefined()
    expect(refusalOf('scratch', 'ToolSearch', { query: 'x' }, [])).toBe(
      'ToolSearch is off in this side chat. Tools on: none.',
    )
  })

  test('a command in the background is refused, since it would report to the main chat', () => {
    expect(
      refusalOf('whole', 'Bash', { command: 'ls', run_in_background: true }, [
        'Bash',
      ]),
    ).toBe(
      'Background commands are off in this side chat: run it in the foreground.',
    )
    expect(refusalOf('whole', 'Bash', { command: 'ls' }, ['Bash'])).toBe(
      undefined,
    )
  })
})

describe('what the side model is told', () => {
  test('whole conversation mode lists the tools that are on', () => {
    expect(toolNoteOf('whole', ['Read', 'Bash'])).toBe(
      'Tools on in this side chat: Read, Bash. A call to any other tool is refused. For one whose inputs you do not know, ToolSearch tells what it does.',
    )
  })

  test('scratch mode needs no list: its request offers only those tools', () => {
    expect(toolNoteOf('scratch', ['Read'])).toBe('')
  })

  test('a search answers with what the matches that are on do, since it cannot load them', () => {
    const found = { matches: ['WebSearch', 'mcp__gmail__send'], query: 'x' }
    const described = [
      { name: 'WebSearch', description: 'Searches the web.' },
      { name: 'mcp__gmail__send', description: 'Sends an email.' },
    ]

    expect(searchAnswerOf(found, ['WebSearch', 'Read'], described)).toBe(
      [
        'Tools that matched and are on in this side chat:',
        '- WebSearch: Searches the web.',
        'This side chat cannot load their input schemas. Call one with the inputs its description names; a wrong input comes back as an error, which usually names the field.',
      ].join('\n'),
    )
    expect(searchAnswerOf(found, ['Read'], described)).toBe(
      'No tool that is on in this side chat matched. Tools on: Read.',
    )
  })
})

describe('scratch tools', () => {
  test('only the built-in tools that are on, MCP tools never', () => {
    expect(
      scratchToolsOf(['Read', 'Bash', 'mcp__bun-docs__search_bun']).map(
        tool => tool.name,
      ),
    ).toEqual(['Read', 'Bash'])
  })

  test("Bash's schema leaves out the background and sandbox switches", () => {
    const [bash] = scratchToolsOf(['Bash'])

    expect(bash?.inputSchema).toEqual({
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command to run' },
        timeout: {
          type: 'number',
          description: 'Timeout in milliseconds, at most 600000',
        },
        description: {
          type: 'string',
          description: 'What the command does, in 5-10 plain words',
        },
      },
      required: ['command'],
    })
  })

  test("WebSearch's mode is offered but not required", () => {
    const [search] = scratchToolsOf(['WebSearch'])

    const properties = search?.inputSchema['properties']

    expect(search?.inputSchema['required']).toEqual(['query'])
    expect(
      typeof properties === 'object' && properties !== null
        ? Object.keys(properties)
        : [],
    ).toEqual(['query', 'allowed_domains', 'blocked_domains', 'mode'])
  })
})

describe('the summary under the quote', () => {
  test('names the mode and what is on; MCP servers count only in whole chat', () => {
    expect(
      summaryOf({ mode: 'whole', groups: DEFAULT_GROUPS }, ['bun-docs']),
    ).toBe('whole chat · files web shell bun-docs')
    expect(
      summaryOf({ mode: 'scratch', groups: DEFAULT_GROUPS }, ['bun-docs']),
    ).toBe('from scratch · files web shell')
    expect(
      summaryOf(
        {
          mode: 'whole',
          groups: { files: false, web: false, shell: false, edit: false },
        },
        [],
      ),
    ).toBe('whole chat · no tools')
  })
})
