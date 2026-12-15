# smartzone: a fresh session before the context gets too big

A model reasons best while its context is small: about the first 150,000
tokens, the "smart zone". Past it, answers get worse. The usual fix is three
steps by hand: run `/handoff`, run `/clear`, then give the fresh session the
handoff document.

smartzone does the three steps for you, in the same Claude Code, between turns:

1. A turn of the main conversation ends with the context at or past the limit.
2. smartzone makes a private folder with `mktemp -d` in `$TMPDIR` (`/tmp`
   when `TMPDIR` is unset), so only you can open it. It runs `/handoff` and
   tells it to save the document there, as `handoff-<time>.md`.
3. When that turn ends, smartzone reads the file, then runs `/clear`.
4. The fresh session's first message is the document, led by
   `Handoff from the previous session (saved at <path>):`.

A toast says when it starts and when the fresh session has the document.

Tested with Claude Code 2.1.347 in the terminal.

## Needs a `/handoff` command

smartzone does not write the document itself: it runs your `/handoff` skill or
command. Without one, it stops at once with the toast
`smartzone stopped: no /handoff command in this session.`

## Install

```
/plugin install smartzone --marketplace lifebugz/cc-marketplace
```

## Settings

| Setting (`/config`)         | Default | What it does                                      |
| :-------------------------- | :------ | :------------------------------------------------ |
| `Smart zone limit (tokens)` | 150000  | The context size that starts a handoff. Min 10000 |

The context size is the one the status line shows: the input tokens of the
last reply.

## When it does nothing

- The turn was a subagent's: only the main conversation counts.
- The turn was stopped (Esc), was refused, or ended on an API error. The next
  turn that ends normally past the limit starts it.
- A handoff is already under way.

## When it stops

smartzone never runs `/clear` without the document in hand. It stops, with a
toast that starts `smartzone stopped:`, when:

| What happened                                | The toast says                                                |
| :------------------------------------------- | :------------------------------------------------------------ |
| No `/handoff` command                        | `no /handoff command in this session.`                        |
| No private folder could be made              | `could not make a private folder for the handoff (<reason>).` |
| `/handoff` could not start                   | `/handoff did not run (<reason>).`                            |
| The `/handoff` turn was stopped or failed    | `/handoff did not finish.`                                    |
| No file at the path, or it could not be read | `/handoff left no readable file at <path>`                    |
| The file is empty                            | `<path> is empty.`                                            |
| The path is a symbolic link or not a file    | `<path> is not a plain file, so it was not read.`             |
| `/clear` could not start                     | `/clear did not run (<reason>).`                              |

## What it costs

One `/handoff` turn each time the limit is passed. The handoff file stays in
its private folder in `$TMPDIR`.
