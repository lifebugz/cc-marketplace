import type { EngineInterface, PromptBox, Register } from 'claude-code'

import { quoteFor } from './format'

const KEY = "'"
const NOTHING_TO_QUOTE =
  'Nothing to quote: select text in the conversation, or copy some.'
const CLIPBOARD_MACOS_ONLY =
  'Nothing selected. Quoting the clipboard works on macOS only.'
const REFUSALS = {
  no_composer: 'there is no prompt box here',
  dialog: 'a dialog holds the keyboard',
  unanswered: 'the prompt box did not answer',
} as const

let columns: number | undefined

async function clipboardText($: EngineInterface): Promise<string | undefined> {
  const { platform } = await $.session.info()
  if (platform !== 'macos') {
    $.ui.toast(CLIPBOARD_MACOS_ONLY)
    return undefined
  }
  const { exitCode, stdout, stderr } = await $.process.run(['pbpaste'])
  if (exitCode !== 0) {
    $.ui.toast(`Could not read the clipboard: ${stderr.trim()}`)
    return undefined
  }
  return stdout
}

async function quoteOfClipboard(
  $: EngineInterface,
  box: Readonly<PromptBox>,
): Promise<string | undefined> {
  const copied = await clipboardText($)
  if (copied === undefined) {
    return undefined
  }
  const text = quoteFor(copied, box, columns)
  if (text === '') {
    $.ui.toast(NOTHING_TO_QUOTE)
    return undefined
  }
  return text
}

async function quoteSelectionOrClipboard($: EngineInterface): Promise<void> {
  const selected = await $.ui.selection()
  const box = await $.prompt.read()
  const fromSelection = quoteFor(selected?.text ?? '', box, columns)
  const text =
    fromSelection === '' ? await quoteOfClipboard($, box) : fromSelection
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
      await quoteSelectionOrClipboard($)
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
