# Experts — OpenCode plugin (M5)

Persistent, consultable experts with memory. Target runtime: OpenCode Desktop **2.2.5**.

Full user guide: [docs/USER_GUIDE.md](../../docs/USER_GUIDE.md).

Quickstart:

```bash
/expert new billing Billing
/expert list
```

Then in the Composer: `@billing Wie läuft das Mahnwesen?` — or use the agent tools
`expert_list`, `expert_consult`, `expert_recall`.

## Installing

`~/.config/opencode/opencode.json` (or the project `opencode.json`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "<path>/plugins/experts",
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

Alternatively, place the directory under `<project>/.opencode/plugins/experts/` (it loads automatically).

After changing `plugins`, restart the app or the server.

## Commands

```
/expert list                 All experts with usage
/expert show <name>          Definition, memory counters, chronos
/expert new <name> [title]    Create a new expert
/expert edit <name>          Show the path of the EXPERT.md
/expert remove <name>        Move to the trash (<root>/.trash/)

/expert remember [@name] [note]              Propose the session as a waiting conversation
/expert memorize <name>                       Condense waiting conversations into notes
/expert review <name> [wording|wording+archive]  Smooth out notes
/expert proposals [name]    Show open proposals
/expert apply <id>          Write proposal (atomic, with fingerprint check)
/expert reject <id>         Discard proposal
/expert history <name>      Show snapshots of an expert
/expert undo <name> [id]   Roll back the last (or named) write
/expert help
```

Learning is always two-stage: **proposal → approval → write**. Proposals live as JSON under
`<root>/<name>/.pending/`; `apply` only writes if `memory.md` has not changed since the
proposal (staleness protection). Nothing is ever saved silently, never deleted (archive instead
of delete).

Commands are dispatched via the Composer (Desktop/TUI). `opencode run "/expert …"` does **not**
execute them.

## Consulting

- **`@name` in the prompt** (e.g. `@billing Question`): the prompt hook replaces known names with
  `expert:<name>` and sets `event.metadata.experts`; the agent calls `expert_consult`.
  Unknown names stay unchanged (`@file` semantics).
- **Tools** (namespace `expert`): `expert_list`, `expert_consult({name, question})`,
  `expert_recall({name, query, scopes?, limit?})`.
- **Skill `experts`**: describes the workflow list → consult; the catalog is fetched at runtime
  via `expert_list`, not embedded.

Consult runs as an isolated `ctx.experimental.generate.text` call with expert instructions +
memory extract + recall findings. Model order: `EXPERT.md` → `defaultModel` →
session model → host default. Read-only; nothing is saved.

## Storage

```
<root>/<name>/
├── EXPERT.md        # Frontmatter + Instructions
├── memory.md        # Chronos · Notes · Open items · Waiting conversations
├── archive.md
├── events.md
└── .pending/        # Proposals (approval gate)
```

Default root: `~/.local/share/opencode/experts`.

## GUI (OpenCode Desktop)

Two surfaces, one RPC contract (`experts`, 12 methods, 2 events):

- **Settings page** (`experts`): create/edit/delete experts (with confirmation), memory and
  archive overview, proposals with apply/reject.
- **Side panel** (region `side`): expert list, recall search across memory/archive,
  consult input — answer as read-only Markdown.

Labels in English. The bundle builds from `src/gui.tsx` via the `gui()` Vite preset
(`npm run build` → `dist/gui-experimental.cjs`, export `./gui-experimental`).

## Development

```bash
cd plugins/experts
npm install
npm run typecheck
npm run build
npm run smoke
npm run smoke:commands
```

`smoke` tests domain/recall/prompt-hook/consult with fake generate; `smoke:commands` tests the
command wiring (incl. lifecycle) with a stub context.

## Status

**M5 — done:** RPC contract (`src/rpc.ts`, 12 methods, 2 events), server handlers
(`src/integration/rpc.ts`), Solid GUI (`src/gui.tsx`: settings page + side panel, English
labels, host primitives only), Vite build (`npm run build` →
`dist/gui-experimental.cjs`). `npm run typecheck` + `npm run build` + `npm run smoke` +
`npm run smoke:commands` green.

**M4 — done:** learning hint (`integration/hint.ts`, threshold `hintAfter`, counters in the
plugin storage, removal on "remember"/new session), history/undo (`storage/history.ts`,
`.history/` snapshots with fingerprint check, `/expert history|undo`), redaction hardening
(`redaction.ts` with 11 rules incl. token rules, central `generate.ts` guard
`redactedGenerate`), docs. `npm run typecheck` + `npm run smoke` +
`npm run smoke:commands` green.

**M3 — done:** lifecycle `remember`/`memorize`/`review` with proposal gate
(`.pending/<id>.json`, `baseFingerprint` staleness check), `/expert proposals|apply|reject`,
secret redaction, SHA-256 event chain, archive with reasons, budget/ranking
(`domain/budget.ts`), transcript cap. `npm run typecheck` + `npm run smoke` +
`npm run smoke:commands` green.

**M2 — done:** tools (`expert_list`/`expert_consult`/`expert_recall`), prompt hook `@name`,
skill `experts`, recall (folding/IDF/date/number), consult via `ctx.experimental.generate.text`.
`npm run typecheck` + `npm run smoke` green; tools verified live in Desktop 2.2.5
(`tools.expert.*`, `expert_list` as the effective name).

**M1 — done:** storage, registry, commands `new/list/show/edit/remove`.
