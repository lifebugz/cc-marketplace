# jump: move between Claude's responses

In a long chat, going back to an earlier answer means a lot of scrolling. This
mod moves the chat to Claude's previous or next response with one key or one
click, and lists every response so you can pick one.

It adds nothing to what Claude reads: no tool, no system prompt text and no
transcript row, also when you use it.

Tested with Claude Code 2.1.350 in the terminal, in the fullscreen view.

## Install

```
/plugin install jump --marketplace lifebugz/cc-marketplace
```

## Use it

| You do      | What happens                                                                                            |
| :---------- | :------------------------------------------------------------------------------------------------------ |
| Option+↑    | The previous response moves to the top of the screen. In the middle of one, its own start comes first   |
| Option+↓    | The next response. After the last one, the chat goes to the bottom and follows new output again         |
| Click ◀ / ▶ | The bar under each text block of Claude, `◀  3 / 12  ▶`, moves to the block before or after it          |
| `/jump`     | A pane lists every response by its first line. ↑ and ↓ move, Enter or a click goes there, Esc closes it |

The bar counts every text block, also the short ones Claude writes between tool
calls, and also while the turn still runs. The first block has no ◀ and the
newest has no ▶: Option+↓ goes on to the bottom.

The keys work at the prompt, also while Claude is working. They start from
what is on your screen, so they also work after you scrolled with the mouse
wheel. A response whose start is on screen, below the top, is the next one.

When there is nowhere to go, a toast in the top right corner says why:

| What happened                          | The toast                                                                 |
| :------------------------------------- | :------------------------------------------------------------------------ |
| Option+↑ above the first response      | `No earlier response.`                                                    |
| `/jump` before Claude answered         | `No responses yet.`                                                       |
| The chat is not in the fullscreen view | `Only the fullscreen view can scroll to a response: run /tui fullscreen.` |
| Claude Code refused to scroll          | `Could not go to that response (<reason>)`                                |

## Settings

`/config` has one row for the mod, "Stop at". It sets where Option+↑, Option+↓
and `/jump` stop; the bar always steps one text block.

| Value             | A response is                                                    |
| :---------------- | :--------------------------------------------------------------- |
| `final` (default) | The last text of each turn: what Claude said when it finished    |
| `every`           | Each text block, also the short ones Claude writes between tools |

## Limits

- Terminal only, and only in the fullscreen view (`/tui fullscreen`). The
  classic view has nothing a mod can scroll, and its clicks never reach Claude
  Code, so it shows no bar. Neither do VS Code and the desktop app.
- Your terminal has to send Option as Alt. In Ghostty that is
  `macos-option-as-alt = true`.
- Option+↑ and Option+↓ also scroll the file list of the `/diff` panel. With
  this mod they move between responses while the keyboard is in the prompt, and
  scroll that list while it is in the panel. Ctrl+↑ and Ctrl+↓ scroll the list
  from both.
- Claude Code hands a mod the newest 4096 messages of a chat, tool calls
  included. In a longer chat the older responses are not listed and have no
  bar.
- After you resume a chat that was compacted, only the responses since the
  compaction are listed and have a bar. In the session where the compaction
  happened, the earlier ones stay.
- A response of the turn Claude is still working on becomes a stop for the
  keys and `/jump` when the turn ends. Its bar shows at once.
- A subagent's own transcript view shows no bar.
