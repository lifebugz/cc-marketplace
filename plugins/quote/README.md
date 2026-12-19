# quote: quote part of Claude's answer in your prompt

The desktop app and VS Code can put part of Claude's answer into the prompt
box as a quote. This mod does the same in the terminal: select text with the
mouse, press Option+', and the selection goes into the prompt box as a
markdown quote, where your cursor is. It can quote the clipboard too, so
text copied in another app works the same way.

It adds nothing to what Claude reads: no tool, no command, no system prompt
text and no transcript row. Claude sees only the message you send.

Tested with Claude Code 2.1.353 in the terminal, in the fullscreen view.

## Install

```
/plugin install quote --marketplace lifebugz/cc-marketplace
```

## Use it

1. Drag over text in the conversation with the mouse.
2. Press Option+' (Option and the apostrophe key, left of Return).
3. Type your question under the quote and send it.

Every line of the selection starts with `> `, and one blank line follows, so
you can type right away:

```
> Use a lock file.

Why a lock file and not a pinned version?
```

Which text Option+' quotes depends on **Copy on select** in `/config` (on
unless you turned it off):

| Copy on select | Option+' quotes                                                  |
| :------------- | :--------------------------------------------------------------- |
| On             | the clipboard: what you copied last, in the chat or in any app   |
| Off            | your selection in the chat; with nothing selected, the clipboard |

So with Copy on select on, select text in the chat or copy it anywhere, then
press Option+'. In the classic view, where Claude Code cannot see your
selection, copy the text and press Option+'.

The quote goes in at the cursor. In the middle of a line it starts on a new
line, and the rest of that line moves under the quote. Quote again to stack
several parts of an answer.

When there is nothing to quote, a toast in the top right corner says why:

| What happened                                | The toast                                                          |
| :------------------------------------------- | :----------------------------------------------------------------- |
| Nothing selected, and the clipboard is empty | `Nothing to quote: select text in the conversation, or copy some.` |
| Nothing selected, on Linux or Windows        | `Nothing selected. Quoting the clipboard works on macOS only.`     |
| A dialog holds the keyboard                  | `Could not quote: a dialog holds the keyboard.`                    |

## Limits

- Terminal only. Quoting a selection needs the fullscreen view
  (`/tui fullscreen`): in the classic view a drag is your terminal's own
  selection, and Claude Code never sees it. Copy it and quote the clipboard
  instead. The desktop app and VS Code have their own Quote.
- Quoting the clipboard works on macOS only (it runs `pbpaste`), and only
  for text.
- Your terminal has to send Option as Alt. In Ghostty that is
  `macos-option-as-alt = true`. Without it, Option+' types `æ`.
- A frame drawn around answers (some themes draw one) is left out of the
  quote: its `│` sides and its top and bottom edges. A table's own borders
  stay. One line keeps every `│` in it, unless a `│` at its start or end
  is the only line-drawing character in it, or it spans the whole width of
  the chat: then its outer `│` are the frame's. A one-column table row,
  `│ alpha │`, loses its borders too. Clipboard text gets the same rules.
- Option+' leaves the clipboard and the selection as they are. So pressing
  it again quotes the same text again.
