import type { EngineInterface, Register } from 'claude-code'

import { quoteFor } from './format'

const KEY = "'"
const COPY_ON_SELECT = 'copyOnSelect'
const NOTHING_TO_QUOTE =
  'Nothing to quote: select text in the conversation, or copy some.'
const CLIPBOARD_MACOS_ONLY =
  'Nothing selected. Quoting the clipboard works on macOS only.'
const REFUSALS = {
  no_composer: 'there is no prompt box here',
  dialog: 'a dialog holds the keyboard',
  unanswered: 'the prompt box did not answer',
} as const

type Source = () => Promise<string | undefined>

let columns: number | undefined

async function clipboardText($: EngineInterface): Promise<string | undefined> {
  const { exitCode, stdout, stderr } = await $.process.run(['pbpaste'])
  if (exitCode !== 0) {
    $.ui.toast(`Could not read the clipboard: ${stderr.trim()}`)
    return undefined
  }
  return stdout
}

async function isCopiedOnSelect($: EngineInterface): Promise<boolean> {
  const rows = await $.config.list()
  return rows.find(row => row.key === COPY_ON_SELECT)?.value === true
}

async function sourcesInOrder($: EngineInterface): Promise<Source[]> {
  const fromSelection: Source = async () => (await $.ui.selection())?.text
  const { platform } = await $.session.info()
  if (platform !== 'macos') {
    return [fromSelection]
  }
  const fromClipboard: Source = async () => clipboardText($)
  return (await isCopiedOnSelect($))
    ? [fromClipboard, fromSelection]
    : [fromSelection, fromClipboard]
}

async function quoteToInsert($: EngineInterface): Promise<string | undefined> {
  const sources = await sourcesInOrder($)
  const box = await $.prompt.read()
  for (const source of sources) {
    const text = quoteFor((await source()) ?? '', box, columns)
    if (text !== '') {
      return text
    }
  }
  $.ui.toast(sources.length === 1 ? CLIPBOARD_MACOS_ONLY : NOTHING_TO_QUOTE)
  return undefined
}

async function quote($: EngineInterface): Promise<void> {
  const text = await quoteToInsert($)
  if (text === undefined) {
    return
  }
  const { isFilled, refusal } = await $.prompt.fill({ text, mode: 'insert' })
  if (!isFilled) {
    const why = refusal === undefined ? 'it was refused' : REFUSALS[refusal]
    $.ui.toast(`Could not quote: ${why}.`)
  }
}

export const register: Register = on => {
  on(
    'ui.key',
    { component: 'Prompt', key: KEY, meta: true },
    async ($, e, next) => {
      if (e.ctrl === true || e.shift === true) {
        return next(e)
      }
      await quote($)
      return {}
    },
  )

  on('ui.render', { component: 'PromptHint' }, async (_$, e, next) => {
    if (e.surface === 'terminal') {
      columns = e.viewport?.columns
    }
    return next(e)
  })
}
