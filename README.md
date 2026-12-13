# opencode-exxperts

Persistent, consultable **experts** for OpenCode: each expert is a unit of knowledge
(definition + durable, human-approved memory) that is consulted read-only from within a
session. Learning happens through an explicit approval gate — **proposal → approval → write**.
Nothing is ever stored or deleted silently.

Target runtime: **OpenCode Desktop 2.2.5** (SDK `@opencode/plugin@2.2.5`).

## What it does

- **Memory per expert** — `notes`, open items, waiting conversations and a chronological
  history, stored in a global directory (`~/.local/share/opencode/experts/`).
- **Consulting** — reference an expert with `@name` in a prompt, or via the agent tools
  `expert_list`, `expert_consult`, `expert_recall`. Answers come from the expert's own
  model call; the session is not modified.
- **Learning lifecycle** — `/expert remember`, `/expert memorize`, `/expert review` produce
  proposals; `/expert apply` writes only after approval, with a staleness check
  (fingerprint). `/expert history` / `/expert undo` roll back writes.
- **GUI** — a Settings page to manage experts and settle proposals, plus a side panel to
  browse and consult (OpenCode Desktop).

## Install

### From Git

```bash
opencode plugin add 'git+https://github.com/xhckx/opencode-exxperts.git#main::path:plugins/experts'
```

Or configure it in `~/.config/opencode/opencode.json` (global) or a project's
`opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "git+https://github.com/xhckx/opencode-exxperts.git#main::path:plugins/experts",
      "options": {
        "root": "~/.local/share/opencode/experts",
        "memoryBudgetTokens": 20000,
        "waitingLimit": 20,
        "defaultModel": null,
        "redactSecrets": true
      }
    }
  ]
}
```

### From a local checkout

Clone the repository and point the config at the plugin directory:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-exxperts/plugins/experts",
      "options": { "root": "~/.local/share/opencode/experts" }
    }
  ]
}
```

Alternatively, drop the plugin directory into `<project>/.opencode/plugins/experts/` —
it is discovered automatically.

After changing `plugins`, restart the app or server.

## Documentation

- [User guide](docs/USER_GUIDE.md) — full usage, commands, lifecycle and troubleshooting
- [Spec](docs/SPEC.md) — architecture and implementation plan
- [Verification notes](docs/VERIFY.md) — host API findings
- [ADRs](docs/adr/) — architectural decisions
- [Plugin README](plugins/experts/README.md) — quick reference for the plugin itself

## Development

```bash
cd plugins/experts
npm install
npm run typecheck && npm run build && npm run smoke && npm run smoke:commands
```

## Credits

This plugin transfers the concept of [exxperts](https://github.com/EXXETA/exxperts) —
"AI colleagues that learn and remember, on your machine, under your control" — to OpenCode:
persistent AI colleagues with governed, approval-gated memory (Remember → Memorize → Review),
local-first storage, and human-approved writes. Thank you to the EXXETA team for the
original idea and the design decisions behind it.