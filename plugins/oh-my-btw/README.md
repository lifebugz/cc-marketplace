# oh-my-btw: a side chat about part of Claude's answer

Claude Code's own `/btw` answers a side question in one reply, with no tools: it
can't read a file or search the web to explain something. This mod opens a side
chat in a pane next to the main chat. You talk with it for as many turns as you
like, and it can use the tools you switch on.

It knows which part you mean: the text you selected with the mouse, or else
Claude's last answer. In the terminal it adds nothing to what Claude reads in
the main chat: no tool, no system prompt text and no transcript row, also when
you use it. In VS Code and the Desktop app, Claude Code itself keeps the
`/oh-my-btw` line you type, with any question after it, and Claude reads that
line in the next turn. In all three, what you ask in the pane and its answers
stay out.

Tested with Claude Code 2.1.348 in the terminal, in the fullscreen view, and
through the protocol that VS Code (2.1.347) and the Desktop app (2.1.347) use,
without their windows.

## Install

```
/plugin install oh-my-btw --marketplace lifebugz/cc-marketplace
```

## Use it

Select some text in Claude's answer with the mouse (or select nothing), then
type `/oh-my-btw`, or `/oh-my-btw <question>` to ask at once. The command also
works while Claude is working.

```
┌ oh my btw ─────────────────────────────────────────────┐
│ ▎ "the text you selected, first 2 lines"               │
│ ▎ whole chat · files web shell                         │
│ › what does "idempotent" mean here?                    │
│                                                        │
│ ✓ Read hooks/register.ts                               │
│                                                        │
│ (the answer, its tables fitted to the pane)            │
│                                                   copy │
│ ───────────────────────────────────────────── 100% ──  │
│ Ask about it                                  ⏎ ask    │
│ New · Whole chat · Tools · To main                     │
└────────────────────────────────────────────────────────┘
```

The two lines at the top show what you asked about, then the mode and the tools
that are on.

| Button                 | What it does                                                                                                           |
| :--------------------- | :--------------------------------------------------------------------------------------------------------------------- |
| `New`                  | Starts an empty side chat. Its place shows `Stop` while an answer runs                                                 |
| `Stop`                 | Stops the answer and any tool call it is running                                                                       |
| `Whole chat`           | Switches to `From scratch` and back. Only before the first question: after it, the button is dim and the mode is fixed |
| `Tools`                | Opens a row of switches: one per group of tools and, in whole chat mode, one per connected MCP server (all start off)  |
| `✓ Files` and the rest | Switch a group of tools on (`✓`) or off (`·`) for the next step                                                        |
| `To main`              | Puts the last side answer, as a quote, into the empty main prompt box. Nothing is sent                                 |

In the thread:

- A tool call is one line: `✓` done, `✗` failed, `·` refused or stopped, and a
  spinner while it runs. A line that ends in `▸` is cut: click it to see all of
  it.
- `copy` under an answer puts that answer, as Markdown, on the clipboard.
- The mouse wheel, or the arrow and page keys while the pane has the keyboard,
  scroll the thread. The line under it shows how far down you are. While an
  answer comes in, the thread stays at its end, unless you scrolled up.
- Tables fit the pane: a column wraps its text, and a table too narrow for its
  columns turns into a list.

`To main` quotes the answer line by line (`> `) and leaves a blank line for you
to type after it. When the main prompt box has text, it fills nothing and says
`Your prompt box has text in it. Send or clear it, then try again.`

## Two modes

**Whole chat** (the default) continues the main chat: the side chat
reads everything Claude has read, then your quote and question. It needs one
finished reply in the main chat first; before that, the pane says to switch to
`From scratch` or to ask again later.

**From scratch** sends only the quoted text and your messages, with a short
system prompt of its own. It uses the session's model.

Both modes keep the thread for this session only. `/clear` and a resume empty
it.

## Tools

| Group     | Tools (those the session has) | Starts |
| :-------- | :---------------------------- | :----- |
| Files     | Read, Grep, Glob, LSP         | on     |
| Web       | WebSearch, WebFetch           | on     |
| Shell     | Bash, PowerShell              | on     |
| Edit      | Edit, Write, NotebookEdit     | off    |
| MCP, each | Every tool of that server     | off    |

- A call runs as the main chat would run it: your permission rules, the
  permission dialog, auto mode's checks and your hooks all apply. The dialog
  says `from the oh-my-btw plugin`.
- While the pane has the keyboard, the dialog waits out of sight and Claude
  Code shows `Waiting for your answer… · esc to go back`. Press Escape to see
  the dialog and answer it, then click the side text box to type there again.
- Edit off removes only the edit tools. With Shell on, the model may offer to
  change a file with a command instead; your permission rules decide, as for
  any command.
- Every other tool is refused, whatever you switch on: Agent, AskUserQuestion,
  the task, plan and schedule tools, and so on. So is a command in the
  background.
- In whole chat mode the model also sees the main chat's tool list, and
  the mod refuses a call to a tool that is off. MCP switches exist only there.
- From scratch offers only the built-in tools of the groups that are on: Read,
  LSP, WebSearch, WebFetch, Bash, Edit, Write and NotebookEdit. Grep, Glob and
  PowerShell are left out there.

## Settings

`/config` has five rows for the mod. They set how each new side chat starts;
the pane's switches change only the chat you are in.

| Row             | Values                                                                    |
| :-------------- | :------------------------------------------------------------------------ |
| Side chat knows | `whole conversation` (default, the pane's `Whole chat`) or `from scratch` |
| Files tools on  | on (default)                                                              |
| Web tools on    | on (default)                                                              |
| Shell tools on  | on (default)                                                              |
| Edit tools on   | off (default)                                                             |

## What it costs

Each answer is one or more model requests: one per step, and a step that calls
tools leads to another. These numbers are from test runs with a main chat of
about 62,000 tokens:

| Mode         | Read from the prompt cache | New input each step                                 |
| :----------- | :------------------------- | :-------------------------------------------------- |
| Whole chat   | the main chat, 62,742      | the side chat so far: 39, then 146, then 1,228      |
| From scratch | nothing                    | system prompt, tools and side chat: 715, then 1,126 |

- In whole chat mode the main chat comes from the prompt cache (a saved
  copy the API reads at a far lower price). The side chat's own messages are
  sent again in full at each step, and none of them is cached, so a big tool
  result costs again at every later step.
- Right after the main chat's first reply, the first side request also wrote
  the main chat to the cache once (31,485 tokens in one test).
- Side requests leave the main chat's cache in place: in a test, the main
  chat's next request after a side chat read 62,543 tokens from the cache.

## Limits

- In VS Code and the Desktop app, type `/oh-my-btw` alone and ask in the pane:
  a question typed after the command reaches Claude in the next turn.
- VS Code and the Desktop app were tested without their windows, so where the
  keys go there is not tested. The quote from a selection needs the terminal's
  fullscreen view (`/tui fullscreen`); elsewhere the quote is Claude's last
  answer.
- In whole chat mode a tool that Claude Code loads on demand (in the
  tests, WebSearch and the MCP tools) can't be loaded into the side chat. When
  the model looks one up, the mod answers with what the tool does, and the
  model calls it with the inputs it names. A wrong input comes back as an
  error, which usually names the field, and the model tries again.
- In the tests, an answer that followed a tool call appeared all at once, not
  word by word.
- WebSearch takes a `mode` in some sessions and not in others. From scratch
  offers it as optional, and a wrong guess comes back as an error.
- After you click a switch, the keys go back to the pane's text box, unless the
  main prompt box has text in it.
- In the terminal you can't select the thread's text with the mouse: use `copy`
  under an answer.
- VS Code draws the thread as plain rows, with Claude Code's own Markdown, since
  it can't run the mod's thread view. The Desktop app gets the thread view, but
  how it draws there was not checked on screen.
- One side chat at a time, and no model picker.
