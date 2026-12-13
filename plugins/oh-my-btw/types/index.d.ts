export type Mode = 'whole' | 'scratch'

export type GroupId = 'files' | 'web' | 'shell' | 'edit'

export type Groups = Readonly<Record<GroupId, boolean>>

export interface Setup {
  readonly mode: Mode
  readonly groups: Groups
}

export interface Block {
  readonly type: string
  readonly [field: string]: unknown
}

export interface Message {
  readonly role: 'user' | 'assistant'
  readonly content: readonly Block[]
}

export type ToolState = 'runs' | 'done' | 'failed' | 'refused' | 'stopped'

export type Row =
  | { readonly kind: 'you'; readonly text: string }
  | {
      readonly kind: 'tool'
      readonly id: string
      readonly label: string
      readonly state: ToolState
    }
  | { readonly kind: 'answer'; readonly text: string }
  | { readonly kind: 'note'; readonly text: string }

export interface Chat {
  readonly thread: number
  readonly setup?: Setup
  readonly servers: readonly string[]
  readonly serversOn: readonly string[]
  readonly isServerListOpen: boolean
  readonly quote: string
  readonly toldQuote: string
  readonly toldTools: string
  readonly rows: readonly Row[]
  readonly messages: readonly Message[]
}

declare module 'claude-code' {
  interface PluginState {
    'oh-my-btw': { chat: Shaped<Chat> }
  }
}
