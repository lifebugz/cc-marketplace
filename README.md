# cc-marketplace

A personal [Claude Code plugin marketplace](https://code.claude.com/docs/en/plugin-marketplaces):
a catalog of plugins that bundle skills, slash commands, subagents, hooks,
mods, and language servers. Add the marketplace once, then install any plugin
from it by name.

## Use this marketplace

```shell
# Add it (from GitHub, or from a local checkout for testing)
/plugin marketplace add lifebugz/cc-marketplace
/plugin marketplace add ./

# Browse and install
/plugin
/plugin install <plugin-name>@lifebugz

# Keep it current
/plugin marketplace update lifebugz
```

## Plugins

Plugins in this repository:

| Plugin                                   | What it does                                                                                                                                                                                                               |
| :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [agent-models](plugins/agent-models)     | Shows the model and effort of each agent in the agent list, as a colored chip and a meter on its row.                                                                                                                      |
| [cashwarm](plugins/cashwarm)             | Keeps the prompt cache of an idle conversation warm, shows when it expires, and counts what the refreshes cost against what they saved. Adds nothing to what Claude reads.                                                 |
| [chrome-profile](plugins/chrome-profile) | Shows Claude and you which Chrome profile, Google account and computer each Claude in Chrome browser is, so Claude can pick the right one for each task. Blocks browsers that are not on this computer.                    |
| [gcp-cost](plugins/gcp-cost)             | Read-only Google Cloud costs from your gcloud login: list prices of any SKU from the Cloud Billing Catalog API, and spend by service, SKU or project from your billing export in BigQuery.                                 |
| [git](plugins/git)                       | Git workflow skills - ship (commit + push + PR) and merge (merge the PR + clean up).                                                                                                                                       |
| [jump](plugins/jump)                     | Option+Up and Option+Down move the chat to Claude's previous or next text block, a ◀ ▶ bar under each one steps through them, and /jump lists every one to pick from. Adds nothing to what Claude reads.                   |
| [oh-my-btw](plugins/oh-my-btw)           | /oh-my-btw opens a side chat about the text you selected, or Claude's last answer: many turns, tools you switch on and off, the whole conversation or a fresh start. In the terminal it adds nothing to what Claude reads. |
| [quote](plugins/quote)                   | Option+' puts the text you selected in the chat, or copied in any app (macOS), into the prompt box as a markdown quote, at the cursor. Terminal only. Adds nothing to what Claude reads.                                   |
| [terraform-lsp](plugins/terraform-lsp)   | Terraform language server (terraform-ls) for code intelligence: diagnostics after edits, and go to definition and find references in .tf and .tfvars files.                                                                |
| [title](plugins/title)                   | Adds /title: Haiku names the session from the conversation, or you type a name, and the session is renamed at once. Costs no context until you use it.                                                                     |

Plugins listed here whose source lives in their own repository:

| Plugin                                                             | What it does                                                                                                                                                                        |
| :----------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [agent-bridge](https://github.com/lifebugz/claude-opencode-bridge) | Lets any Claude Code session message any opencode session on the same computer, and the other way round: two tools on each side, and the agent replies only when a reply is needed. |
| [htl](https://github.com/lifebugz/htl)                             | Human in the loop: Claude hands you a job it truly cannot do (a 2FA login, a missing secret, a physical step, a payment), you answer in a pane, and Claude carries on.              |
| [mermaid](https://github.com/lifebugz/cc-mermaid)                  | Unofficial Mermaid diagram plugin: draft, validate, render, and generate diagrams from code, dependencies and git history.                                                          |
| [typofix](https://github.com/lifebugz/typofix)                     | Checks the spelling and grammar of your prompt as you type, with 3 fixes for each mistake, and rewrites the whole draft with Haiku when you ask.                                    |

## Repository structure

```
cc-marketplace/
├── .claude-plugin/
│   └── marketplace.json        # the catalog (name, owner, plugins[])
├── plugins/                    # one subdirectory per plugin
│   └── <plugin-name>/
│       ├── .claude-plugin/plugin.json
│       ├── skills/  commands/  agents/  hooks/  bin/  tests/
├── .claude-types/              # mod API types, synced from Claude Code
├── scripts/                    # helpers behind the package.json scripts
├── package.json                # bun scripts: typecheck, lint, test, validate
├── tsconfig*.json  eslint.config.js  .prettierrc.json
├── CLAUDE.local.md             # personal notes (git-ignored)
└── LICENSE                     # MIT
```

## Add a plugin

1. Create the plugin directory and manifest:
   ```shell
   mkdir -p plugins/my-plugin/.claude-plugin
   cat > plugins/my-plugin/.claude-plugin/plugin.json <<'JSON'
   { "name": "my-plugin", "description": "What it does", "version": "0.1.0" }
   JSON
   ```
2. Add components **at the plugin root** - e.g. a skill at
   `plugins/my-plugin/skills/my-skill/SKILL.md`. Only `plugin.json` may live
   inside `.claude-plugin/`.
3. Register it in `.claude-plugin/marketplace.json`:
   ```json
   {
     "name": "my-plugin",
     "source": "./plugins/my-plugin",
     "description": "What it does"
   }
   ```
4. Check and test:
   ```shell
   bun install
   bun run check
   ```
   Then, inside Claude Code: `/plugin marketplace add ./` and
   `/plugin install my-plugin@lifebugz`. Run `/reload-plugins` after edits.

See [`plugins/README.md`](plugins/README.md) for the per-plugin layout, what
`bun run check` runs, and how to develop a mod.

## Naming rules

- Marketplace and plugin `name` fields must be **kebab-case, no spaces**.
- Relative `source` paths start with `./` and must not contain `..`.
- Reference bundled files with `${CLAUDE_PLUGIN_ROOT}`, never absolute paths.

## License

[MIT](LICENSE) © lifebugz
