import type { BuiltinToolInputs } from 'claude-code'

import type { GroupId, Groups, Mode, Setup } from '../types'

export interface Group {
  readonly id: GroupId
  readonly label: string
  readonly tools: readonly string[]
}

export interface Described {
  readonly name: string
  readonly description: string
}

export interface ScratchTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

type Schema = Readonly<Record<string, unknown>>

type Field =
  'left out' | { readonly schema: Schema; readonly isRequired: boolean }

type IsOptional<T, K extends keyof T> =
  Partial<Pick<T, K>> extends Pick<T, K> ? true : false

type FieldSpec<T, K extends keyof T> =
  | {
      readonly schema: Schema
      readonly isRequired: IsOptional<T, K> extends true ? false : true
    }
  | (IsOptional<T, K> extends true ? 'left out' : never)

interface ToolSpec<T> {
  readonly description: string
  readonly fields: { readonly [K in keyof T]-?: FieldSpec<T, K> }
  readonly sessionFields?: Readonly<Record<string, Field>>
}

type ScratchName =
  | 'Read'
  | 'LSP'
  | 'WebSearch'
  | 'WebFetch'
  | 'Bash'
  | 'Edit'
  | 'Write'
  | 'NotebookEdit'

type SessionField = 'mode'

type Specs = {
  readonly [N in ScratchName]: ToolSpec<
    Omit<BuiltinToolInputs[N], SessionField>
  >
}

export const TOOL_SEARCH = 'ToolSearch'

const MCP_PREFIX = 'mcp__'

export const GROUPS: readonly Group[] = [
  { id: 'files', label: 'Files', tools: ['Read', 'Grep', 'Glob', 'LSP'] },
  { id: 'web', label: 'Web', tools: ['WebSearch', 'WebFetch'] },
  { id: 'shell', label: 'Shell', tools: ['Bash', 'PowerShell'] },
  { id: 'edit', label: 'Edit', tools: ['Edit', 'Write', 'NotebookEdit'] },
]

const text = (description: string): Schema => ({
  type: 'string',
  description,
})

const SPECS: Specs = {
  Read: {
    description:
      'Reads a file from the local filesystem and returns its lines, numbered from 1. Read a big file in parts with offset and limit.',
    fields: {
      file_path: {
        schema: text('The absolute path to the file to read'),
        isRequired: true,
      },
      offset: {
        schema: {
          type: 'number',
          description: 'The line number to start reading from',
        },
        isRequired: false,
      },
      limit: {
        schema: { type: 'number', description: 'The number of lines to read' },
        isRequired: false,
      },
      pages: {
        schema: text('Page range for PDF files, such as "1-5"'),
        isRequired: false,
      },
      allow_large: 'left out',
    },
  },
  LSP: {
    description:
      'Asks the language server about code: a definition, references, hover text, the symbols of a file or the workspace, implementations, calls in and out.',
    fields: {
      operation: {
        schema: {
          type: 'string',
          enum: [
            'goToDefinition',
            'findReferences',
            'hover',
            'documentSymbol',
            'workspaceSymbol',
            'goToImplementation',
            'prepareCallHierarchy',
            'incomingCalls',
            'outgoingCalls',
          ],
        },
        isRequired: true,
      },
      filePath: {
        schema: text('The absolute or relative path to the file'),
        isRequired: true,
      },
      line: {
        schema: { type: 'number', description: 'The line number, from 1' },
        isRequired: true,
      },
      character: {
        schema: {
          type: 'number',
          description: 'The character offset in the line, from 1',
        },
        isRequired: true,
      },
      query: {
        schema: text('The symbol name to search for (workspaceSymbol only)'),
        isRequired: false,
      },
    },
  },
  WebSearch: {
    description:
      'Searches the web and returns the results with their links. Cite the links you use.',
    fields: {
      query: { schema: text('The search query'), isRequired: true },
      allowed_domains: {
        schema: { type: 'array', items: { type: 'string' } },
        isRequired: false,
      },
      blocked_domains: {
        schema: { type: 'array', items: { type: 'string' } },
        isRequired: false,
      },
    },
    sessionFields: {
      mode: {
        schema: {
          type: 'string',
          enum: ['standard', 'extended'],
          description:
            'standard: quick and cheap, for most lookups. extended: thorough and fresh, several times the cost. If the tool says it takes no mode, leave it out.',
        },
        isRequired: false,
      },
    },
  },
  WebFetch: {
    description:
      'Fetches a web page and answers a prompt about its content. The URL must be a full http or https URL.',
    fields: {
      url: { schema: text('The URL to fetch'), isRequired: true },
      prompt: {
        schema: text('What to find out from the page'),
        isRequired: true,
      },
      offset: {
        schema: {
          type: 'number',
          description:
            'Character position to read on from, as the previous result gave it',
        },
        isRequired: false,
      },
    },
  },
  Bash: {
    description:
      'Runs a shell command in the working directory and returns its output. Use it to search files (grep, find, ls) and to check facts. Commands that change things ask the user first.',
    fields: {
      command: { schema: text('The command to run'), isRequired: true },
      timeout: {
        schema: {
          type: 'number',
          description: 'Timeout in milliseconds, at most 600000',
        },
        isRequired: false,
      },
      description: {
        schema: text('What the command does, in 5-10 plain words'),
        isRequired: false,
      },
      run_in_background: 'left out',
      dangerouslyDisableSandbox: 'left out',
    },
  },
  Edit: {
    description:
      'Replaces old_string with new_string in a file. old_string must occur exactly once unless replace_all is true. Read the file first.',
    fields: {
      file_path: {
        schema: text('The absolute path to the file'),
        isRequired: true,
      },
      old_string: { schema: text('The text to replace'), isRequired: true },
      new_string: { schema: text('The text to put in'), isRequired: true },
      replace_all: {
        schema: { type: 'boolean', description: 'Replace every occurrence' },
        isRequired: false,
      },
    },
  },
  Write: {
    description:
      'Writes a whole file, replacing what it held. Read an existing file first.',
    fields: {
      file_path: {
        schema: text('The absolute path to the file'),
        isRequired: true,
      },
      content: { schema: text('The whole content'), isRequired: true },
    },
  },
  NotebookEdit: {
    description: 'Replaces, inserts or deletes one cell of a Jupyter notebook.',
    fields: {
      notebook_path: {
        schema: text('The absolute path to the notebook'),
        isRequired: true,
      },
      cell_id: {
        schema: text('The cell to edit, or to insert after'),
        isRequired: false,
      },
      new_source: { schema: text('The new source'), isRequired: true },
      cell_type: {
        schema: { type: 'string', enum: ['code', 'markdown'] },
        isRequired: false,
      },
      edit_mode: {
        schema: { type: 'string', enum: ['replace', 'insert', 'delete'] },
        isRequired: false,
      },
    },
  },
}

function isScratchName(name: string): name is ScratchName {
  return Object.hasOwn(SPECS, name)
}

function schemaOf(fields: Readonly<Record<string, Field>>): Schema {
  const sent = Object.entries(fields).flatMap(([name, field]) =>
    typeof field === 'string'
      ? []
      : [{ name, schema: field.schema, isRequired: field.isRequired }],
  )
  return {
    type: 'object',
    properties: Object.fromEntries(
      sent.map(field => [field.name, field.schema]),
    ),
    required: sent.filter(field => field.isRequired).map(field => field.name),
  }
}

export function serverOf(tool: string): string | undefined {
  if (!tool.startsWith(MCP_PREFIX)) {
    return undefined
  }
  const end = tool.indexOf('__', MCP_PREFIX.length)
  return end <= MCP_PREFIX.length
    ? undefined
    : tool.slice(MCP_PREFIX.length, end)
}

export function serversOf(tools: readonly string[]): readonly string[] {
  const servers = tools.flatMap(tool => {
    const server = serverOf(tool)
    return server === undefined ? [] : [server]
  })
  return [...new Set(servers)].sort((a, b) => a.localeCompare(b))
}

export function isOn(
  tool: string,
  groups: Groups,
  serversOn: readonly string[],
): boolean {
  const server = serverOf(tool)
  if (server !== undefined) {
    return serversOn.includes(server)
  }
  return GROUPS.some(group => groups[group.id] && group.tools.includes(tool))
}

export const MODE_LABELS: Readonly<Record<Mode, string>> = {
  whole: 'Whole chat',
  scratch: 'From scratch',
}

export function summaryOf(setup: Setup, serversOn: readonly string[]): string {
  const on = [
    ...GROUPS.filter(group => setup.groups[group.id]).map(group =>
      group.label.toLowerCase(),
    ),
    ...(setup.mode === 'whole' ? serversOn : []),
  ]
  const tools = on.length === 0 ? 'no tools' : on.join(' ')
  return `${MODE_LABELS[setup.mode].toLowerCase()} · ${tools}`
}

export function toolsOn(
  available: readonly string[],
  groups: Groups,
  serversOn: readonly string[],
): readonly string[] {
  return available.filter(tool => isOn(tool, groups, serversOn))
}

export function listOf(tools: readonly string[]): string {
  return tools.length === 0 ? 'none' : tools.join(', ')
}

export function toolNoteOf(mode: Mode, on: readonly string[]): string {
  return mode === 'whole'
    ? `Tools on in this side chat: ${listOf(on)}. A call to any other tool is refused. For one whose inputs you do not know, ${TOOL_SEARCH} tells what it does.`
    : ''
}

export function refusalOf(
  mode: Mode,
  tool: string,
  input: Readonly<Record<string, unknown>>,
  on: readonly string[],
): string | undefined {
  const isAllowed =
    on.includes(tool) || (mode === 'whole' && tool === TOOL_SEARCH)
  if (!isAllowed) {
    return `${tool} is off in this side chat. Tools on: ${listOf(on)}.`
  }
  return input['run_in_background'] === true
    ? 'Background commands are off in this side chat: run it in the foreground.'
    : undefined
}

export function scratchToolsOf(on: readonly string[]): readonly ScratchTool[] {
  return on.filter(isScratchName).map(name => ({
    name,
    description: SPECS[name].description,
    inputSchema: schemaOf({
      ...SPECS[name].fields,
      ...SPECS[name].sessionFields,
    }),
  }))
}

export function matchesOf(result: unknown): readonly string[] | undefined {
  if (typeof result !== 'object' || result === null || !('matches' in result)) {
    return undefined
  }
  const { matches } = result
  return Array.isArray(matches)
    ? matches.filter((match): match is string => typeof match === 'string')
    : undefined
}

function lineOf(name: string, tools: readonly Described[]): string {
  const description = tools.find(tool => tool.name === name)?.description
  return description === undefined || description === ''
    ? `- ${name}`
    : `- ${name}: ${description}`
}

export function searchAnswerOf(
  result: unknown,
  on: readonly string[],
  tools: readonly Described[],
): string {
  const found = (matchesOf(result) ?? []).filter(tool => on.includes(tool))
  return found.length === 0
    ? `No tool that is on in this side chat matched. Tools on: ${listOf(on)}.`
    : [
        'Tools that matched and are on in this side chat:',
        ...found.map(name => lineOf(name, tools)),
        'This side chat cannot load their input schemas. Call one with the inputs its description names; a wrong input comes back as an error, which usually names the field.',
      ].join('\n')
}
