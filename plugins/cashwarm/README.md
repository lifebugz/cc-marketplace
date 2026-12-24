# cashwarm: keep the prompt cache warm, and see what it costs

When you step away from a conversation, its prompt cache (the API's saved copy
of the conversation so far) expires: after 1 hour on a Claude subscription,
after 5 minutes on an API key. Your next message then pays to write the whole
conversation into the cache again, instead of reading it at a far lower price.

cashwarm does four things:

- It **shows the cache's state**: warm or cold, when it expires, and what a cold
  return would cost.
- It **refreshes the cache** just before it expires, for up to 12 hours after
  your last message.
- It **refreshes on demand**: this chat, or every open chat, when you ask.
- It **counts the money honestly**: what the refreshes cost, what they saved,
  and the net, also when the net is a loss.

It adds nothing to what Claude reads: no tool, no skill, no system prompt text,
and no row in the conversation.

Needs Claude Code 2.1.333 or later. Tested with Claude Code 2.1.341 in the
terminal. An earlier build of cashwarm (without refresh on demand) was also
tested in the VS Code extension (2.1.332) and with the Desktop app's bundled
2.1.331. The two refresh-on-demand buttons were pressed through the VS Code
extension's Claude Code (2.1.340) and the Desktop app's (2.1.337) without their
windows, so how those windows draw the buttons was not looked at.

## Install

```
/plugin install cashwarm --marketplace lifebugz/cc-marketplace
```

There is nothing to set up. The defaults: refreshing on, 5 minutes of lead, a
12 hour window.

## What you see

**Terminal:** a status line under the prompt.

```
⚠ cashwarm: ● warm 42m · expires 18:12 · next refresh 18:07 · net +$18.82 (7d)
⚠ cashwarm: ● warm 42m · expires 18:12 · refresh off · cold costs ≈ $2.55 · net +$18.82 (7d)
⚠ cashwarm: ● warm 38m · expires 05:12 · 12h reached, no more refreshes · net +$18.82 (7d)
⚠ cashwarm: ○ cold since 05:12 · next message re-writes 327k ≈ $2.55 · net +$18.82 (7d)
⚠ cashwarm: LOSING −$4.70 (7d) · ● warm 42m · expires 18:12 · next refresh 18:07
```

`/cashwarm` opens and closes a pane with the countdown, the planned refreshes,
and the money: spent, saved, net, where the spent money went, and the net per
day. If a conversation that cashwarm kept warm still came back cold, the pane
also says why, as Claude Code reports it (for example "the system prompt
changed"). `/cashwarm now` and `/cashwarm all` refresh on demand (see below).
A typed `/cashwarm` line leaves no row in the conversation.

**VS Code and Desktop:** one row above the prompt box with the same state and
a `cashwarm ▸` button that opens the pane. There is no command to type there.

The pane's buttons turn refreshing on and off, refresh this chat or every open
chat now, change the window (4, 8, 12 or 24 hours), switch the money view
(this session, 7 days, all time), and reset the stats (two presses).

When the net of the last 7 days is negative, cashwarm says so first: `LOSING`
at the start of the status line, a red `Losing` segment in the row, and a
banner at the top of the pane with the amount, the main reason, and two
buttons: turn off, or shorten the window to 4 hours.

## Settings

Change them in `/config`, or with the pane's buttons.

| Setting       | Default | What it does                                                                                 |
| :------------ | :------ | :------------------------------------------------------------------------------------------- |
| `enabled`     | `true`  | Refresh the cache. Off: cashwarm only shows the cache's state                                |
| `leadMinutes` | `5`     | How long before the expiry a refresh is sent (1 to 30). Held to 1 minute on a 5 minute cache |
| `windowHours` | `12`    | How long after your last message the cache is kept warm (0.1 to 24)                          |

A changed setting reloads the mod, and Claude Code prints one dim line in the
transcript that says so. Claude does not read that line.

The VS Code extension has no `/config` menu. A change you make there with the
pane's buttons is kept in cashwarm's own store instead, and applies to every
session until the setting itself changes, in `/config` or with
`claude plugin configure`.

## How a refresh works

A refresh is one small request that re-sends your conversation as Claude Code
last sent it, plus one line that asks for the reply `ok`. The API reads the
conversation from the cache, which restarts its lifetime. The request is not
saved in the conversation, and Claude does not see it.

cashwarm sends a refresh when all of these hold:

- refreshing is on, and no request of the conversation is in flight;
- at least one turn of the conversation has finished, and what that turn left
  in the cache covers at least 90% of what is cached now;
- the cache would expire within the lead time, and has not expired yet;
- the cache would expire before the window ends;
- one more refresh still costs less than what a cold return costs (the cap).

A refresh that reads less than 90% of the cached conversation found the cache
gone. cashwarm counts its cost as a miss and stops until your next message.
A refresh that fails with an API error is tried up to 3 times before the cache
expires, then cashwarm stops and says why.

## Refresh on demand

| Where     | How you ask                                                              | What happens                                               |
| :-------- | :----------------------------------------------------------------------- | :--------------------------------------------------------- |
| Terminal  | `/cashwarm now`                                                          | refreshes this chat, then one line with the result         |
| Terminal  | `/cashwarm all`                                                          | asks every open chat, then a summary line 12 seconds later |
| The pane  | `refresh now` (key `n`) and `refresh all` (key `a`)                      | the same two actions; the only way in VS Code and Desktop  |
| Any shell | `claude -p '/cashwarm-all' --no-session-persistence --strict-mcp-config` | asks every open chat, waits 9 seconds, prints the summary  |

In a session, the summary is one line. Each part lists its chats, by title
and folder:

```
refreshed 2 chats ≈ $0.13 (taxes 2026 [home], Fix the login bug [shop]) · 1 cold (api)
```

In a shell, it is the counts on one line, then one line for each chat with its
title and the folder it was opened in:

```
cashwarm: refreshed 2 chats ≈ $0.13 · 1 cold
  refreshed ≈ $0.07  taxes 2026         ~/work/home
  refreshed ≈ $0.06  Fix the login bug  ~/work/shop
  cold               -                  ~/work/api
```

The title is the one you gave the session (`/rename`, `claude --name`, a hook
that names sessions), or else the one Claude Code generated for it, cut to 32
characters. Claude Code does not hand a mod the generated title, so each
session reads both kinds from the title rows of its own conversation file,
with one `grep`: when it starts, after each finished turn, and after
`/rename`. A chat with no title yet is shown by its folder alone. The folder
is the session's project root: where it was started, or where `/cd` took it.

A refresh on demand is sent whenever the cache is still warm. It does not ask
whether refreshing is on, whether the window or the cap is reached, or whether
the model has a list price (such a refresh is counted as $0.00, beside what
Claude Code's own cost ledger says). It is counted like every other refresh.
It is one refresh: it starts no schedule of its own, and when it fails it
takes nothing from the three tries of the automatic refresh.

A refresh that was paid for but did not keep the cache is shown with its cost:
`found the cache gone`, or `reset during the refresh` when the conversation
was cleared or compacted while the refresh ran.

No refresh is sent, and the line says why, in these cases:

| The line says                  | When                                                                                                                                                           | Why no refresh                                                    |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------- |
| cold                           | the cache expired, or has under 30 seconds left                                                                                                                | a refresh would write the whole conversation again                |
| cache gone                     | an earlier refresh found the cache gone                                                                                                                        | the same cost as cold                                             |
| no finished turn               | no turn has finished, or an interrupted turn added more than 10%                                                                                               | a refresh can only re-send up to the last finished turn           |
| only one request on this cache | the chat has sent one request since its cache began: one short exchange with no tool call, or the first request after `/clear`, a compaction or a model switch | measured: that refresh reads about half and writes the rest again |
| busy                           | a request of the chat is in flight, or a refresh is running                                                                                                    | that request refreshes the cache itself                           |
| already fresh                  | the cache was warmed less than a minute ago                                                                                                                    | nothing to gain; asking twice in a row pays once                  |
| nothing cached                 | the chat has no reply yet                                                                                                                                      | there is nothing to refresh                                       |

"Every open chat" means every running Claude Code session that draws cashwarm
(terminal, VS Code, Desktop). The asking session writes one call into the
plugin's store, which the sessions share. Each session looks at it every 5
seconds, answers a call younger than 30 seconds once, and writes its result
back. A session that has not finished in time shows as `still refreshing`.
A closed session cannot be reached.

Each session also writes into the store that it is open: on its first tick,
then once a minute, and it takes that back when it ends. An open chat that
gave no answer to a call is counted, by name, at the end of the summary:

```
refreshed 1 chat ≈ $0.07 (taxes 2026 [home]) · 2 did not answer (api, story [books])
```

A chat counts as open for 3 minutes after it last said so, so a session that
crashed can show as `did not answer` for up to 3 minutes.

One kind of chat is still missing from the summary with no sign: a chat that
runs cashwarm 0.1.0 because it was opened before the update. It neither reads
the call nor says that it is open. Restart it, or run `/reload-plugins` in it.

The shell line starts Claude Code with no screen and no model request: it
costs nothing by itself and takes about 11 seconds, 9 of them the wait.
`/cashwarm-all` is hidden from the terminal's command list; typed there, it
does what `/cashwarm all` does.

## The math

`P` is the number of cached tokens. Per token, `b` is the input price, `r` the
cache read price, `o` the output price, and `w` the cache write price: `2b`
for a 1 hour cache, `1.25b` for a 5 minute cache.

- One refresh costs `C = P·r + t_in·b + t_out·o`, where `t_in` and `t_out` are
  the refresh's own few input and output tokens. cashwarm starts from 50 and
  200 and then uses the averages it measures.
- One cold return costs `Δ = P·(w − r)` more than a warm one.
- With a 1 hour cache and 5 minutes of lead, a refresh goes out every 55
  minutes: 12 refreshes keep the cache warm for 12 hours.
- The cap: at most `⌊Δ / C⌋` refreshes after one message. On a long
  conversation the window ends first; on a short one the cap does.

Examples at list prices, with a 1 hour cache:

| Model      | Cached tokens | One refresh | One cold return | Cap | 12 refreshes |
| :--------- | :------------ | :---------- | :-------------- | :-- | :----------- |
| Opus 5.6   | 100,000       | $0.0242     | $0.78           | 32  | $0.29        |
| Opus 5.6   | 300,000       | $0.0642     | $2.34           | 36  | $0.77        |
| Sonnet 5.6 | 100,000       | $0.0121     | $0.39           | 32  | $0.15        |
| Fable 5.2  | 300,000       | $0.0684     | $4.74           | 69  | $0.82        |
| Opus 5.6   | 2,000         | $0.0046     | $0.02           | 3   | (cap: 3)     |

So a window pays off when you come back, after more than one cache lifetime,
in at least one of every `Δ / (12·C)` or so idle stretches. cashwarm does not
guess that for you: it shows what happened.

## How the money is counted

- **Spent** is every refresh, priced from its own token counts the moment it
  finishes. That includes refreshes for a conversation you never came back to,
  refreshes you did not need, and misses.
- **Saved** counts only when all three are true: you sent a message; more than
  one cache lifetime had passed since your last request, so without cashwarm
  the cache was gone; and that message read at least 90% of the cached
  conversation from the cache. The amount is that message's cache read tokens
  times `(w − r)`.
- **Net** is saved minus spent, shown with its sign.
- **Where it went** splits the spent money: paid off, never came back, not
  needed (you came back before the cache expired), and miss.
- **Missed while off** is an estimate of what refreshing would have done for
  the cold returns you made while it was off. It is kept apart from the real
  numbers. A cold return that Claude Code puts down to a change in the request
  (the tools, the system prompt, the model or another setting) is left out: no
  refresh could have kept that cache.

The dollars are estimates at list prices (the price table's date is in the
pane). On a subscription they stand for plan usage, not a charge. cashwarm
also records what Claude Code's own cost ledger says for each refresh, and the
pane shows both numbers when they differ by more than 5%.

The stats are kept per session in the plugin's store and summed for the 7 day
and all time views. A session untouched for 90 days is folded into one total.
Every refresh and return is also written to a log file under the plugin's data
folder, in `log/`.

## Limits

- **Idle compaction comes first.** Where idle compaction is on (Claude Code's
  default), a conversation of 200,000 tokens or more on a 1 hour cache is
  compacted after about 54 minutes of idle time, before the first refresh.
  Nothing is left to keep warm then, so cashwarm stops for that conversation.
  cashwarm never stops or changes a compaction.
- **Usage windows are not checked.** The plan this was tested on has only a
  weekly usage window. On a plan with a five-hour window, whether a refresh
  starts or moves that window was not tested.
- **The first refresh of a chat with one request is a miss.** Measured on
  Claude Code 2.1.341 with a single short exchange and no tool call: the
  refresh read 31,417 tokens and wrote 31,169 again, 6.5 times the cost of a
  normal refresh. A refresh on demand refuses that case. The automatic refresh
  still sends it, counts it as a miss and stops, as it did in 0.1.0. The first
  request after `/clear`, a compaction or a model switch is refused the same
  way; whether a refresh there would really miss was not measured.
- **After an interrupted turn**, a refresh can only re-send the conversation up
  to the last finished turn. If the interrupted turn added more than 10% to
  the cache, cashwarm does not refresh until a turn finishes.
- **During a long tool call**, a refresh works, but costs a few times more
  than an idle one: the model answers over an unfinished turn.
- **After `/rewind`**, cashwarm goes on refreshing the shorter conversation.
  It learns the new size from the next refresh, so until then the pane and
  the status line still show the cost of going cold for the longer one. A
  rewind that leaves nothing stops refreshing until your next message.
- **A cold return can still read a shared part** of the system prompt that
  another session kept warm. cashwarm's 90% rule keeps such a return from
  counting as a saving, and a saving it counts includes that shared part.
- **A refresh the network holds up can arrive too late.** While the network is
  down, Claude Code retries the request by itself, and a mod cannot cancel it.
  If it gets through only after the cache expired, it is a miss: it pays to
  write the conversation again, and cashwarm counts that and stops.
- **Timers do not run while the computer sleeps.** A refresh that would fire
  after the cache expired is not sent. After a sleep, cashwarm also waits
  until the computer has been awake for one minute before it refreshes: a
  request sent in a short wake can be held up by the next sleep and arrive
  as a miss. On a 5 minute cache that wait usually means no refresh.
- **Each refresh pays for a few output tokens**: a mod's request cannot ask for
  zero.
- **A model with no list price yet** is shown without refreshing: cashwarm does
  not borrow another model's price. See [Prices of new models](#prices-of-new-models).
- **Remote Control and cloud sessions** draw nothing of a mod's.
- **Under `claude -p` and the Agent SDK** cashwarm tracks nothing and sends
  no refresh. `/cashwarm-all` there only asks the open chats.
- **A typed command in VS Code and Desktop is stored in the conversation**,
  whatever a mod answers. That is why `/cashwarm` is a terminal command and
  the pane has buttons. `/cashwarm-all` typed there would leave its line in
  the conversation.

## Prices of new models

cashwarm ships with a price table. When a chat runs on a Claude model the table
does not list, cashwarm reads Anthropic's public
[price page](https://platform.claude.com/docs/en/about-claude/pricing) by
itself, and refreshing starts as soon as the price is found. No update of the
plugin is needed.

- The request is a plain page read from `platform.claude.com`. cashwarm adds
  nothing to it about you, the chat or the model. It is also sent when
  refreshing is off, because the pane shows costs then too.
- The table it finds is kept on your computer for every chat. While every model
  you use has a price, no request is sent.
- When the page cannot be read or does not list the model yet, cashwarm says
  so, leaves refreshing paused, and asks again after an hour.
- A changed price of a model that is already listed is picked up after the next
  time the page is read, or with a new version of the plugin. A chat that is
  already open and has a price keeps it until it restarts.

To update the table that ships with the plugin, run this from the repository's
root. It writes `plugins/cashwarm/hooks/prices.ts`:

```
bun scripts/cashwarm-prices.ts
```
