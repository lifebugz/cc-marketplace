# agent-models: model and effort on every agent row

The agent list under the prompt shows each agent's name, task, time and
tokens. This mod adds which model the agent runs on and at what effort, as a
colored chip and a five-cell meter at the start of its row:

```
● main
○ ◆ Opus 5.5    ▰▰▰▱▱ high    general-purpose  Sleep 150s then done (opus)
○ ◆ Sonnet 5.5  ▰▰▱▱▱ medium  general-purpose  Sleep 150s then done (sonnet)
○ ◆ Haiku 5.5   ▰▰▱▱▱ medium  general-purpose  Sleep 150s then done (haiku)
```

Tested with Claude Code 2.1.337 in the terminal.

## Install

```
/plugin install agent-models --marketplace lifebugz/cc-marketplace
```

There is nothing to set up: the mod has no settings.

## What it shows

| Part     | Where it comes from                                                                                                        |
| :------- | :------------------------------------------------------------------------------------------------------------------------- |
| Model    | The model that answered the agent's last request; before its first request, the model it was started with                  |
| Effort   | The effort its last request really sent, after model limits; before its first request, the effort it was started with      |
| Color    | One color for each family: Fable, Opus, Sonnet, Haiku. A model the mod cannot read is shown by its id, in the normal color |
| No meter | The request sent no effort (the model takes none), or the agent has none set and takes the session's                       |

The chips of all rows are as wide as the longest model name in the list, so the
columns line up. Below 70 columns the meter is left out and the word stays.

A teammate in a pane of its own has no model the mod can read, so its row is
left as it is.

In the desktop app, VS Code and the mobile apps, which draw the row as one
line, the model and effort go in front of the row's words instead:
`Opus 5.5 · high · Build tracker item B01`.
