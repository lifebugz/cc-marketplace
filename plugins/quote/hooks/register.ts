import type { EngineInterface, Register } from 'claude-code'

import { quoteFor } from './format'

const KEY = "'"
const NOTHING_SELECTED =
  'Nothing selected. Drag over text in the conversation first.'
const NOT_FULLSCREEN = 'Quoting needs the fullscreen view: run /tui fullscreen.'
const REFUSALS = {
  no_composer: 'there is no prompt box here',
  dialog: 'a dialog holds the keyboard',
  unanswered: 'the prompt box did not answer',
} as const

let isFullscreen: boolean | undefined
let columns: number | undefined

async function quoteSelection($: EngineInterface): Promise<void> {
  const selected = await $.ui.selection()
  const box = await $.prompt.read()
  const text = quoteFor(selected?.text ?? '', box, columns)
  if (text === '') {
    $.ui.toast(isFullscreen === false ? NOT_FULLSCREEN : NOTHING_SELECTED)
    return
  }
  const { isFilled, refusal } = await $.prompt.fill({ text, mode: 'insert' })
  if (!isFilled) {
    const why = refusal === undefined ? 'it was refused' : REFUSALS[refusal]
    $.ui.toast(`Could not quote the selection: ${why}.`)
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
      await quoteSelection($)
      return {}
    },
  )

  on('ui.render', { component: 'PromptHint' }, async (_$, e, next) => {
    if (e.surface === 'terminal') {
      isFullscreen = e.viewport?.isFullscreen
      columns = e.viewport?.columns
    }
    return next(e)
  })
}
