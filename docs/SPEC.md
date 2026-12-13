# OpenCode Experts — Implementation Plan (Phase 1)

Status: Draft · 2026-12-11
Target runtime: **OpenCode Desktop 2.2.5** (bundled CLI `v2.2.5`), SDK `@opencode/plugin@2.2.5`
Foundations: [CONTEXT.md](../CONTEXT.md), [ADR 0001–0005](./adr/), [VERIFY.md](./VERIFY.md)

Goal: An OpenCode V2 plugin that provides experts as persistent, consultable units of knowledge with approval-gated memory.

---

## 1. Architecture overview

A plugin package with three parts:

| Part | Export | Runs in | Task |
|---|---|---|---|
| Server | `.` / `./server` | OpenCode server | storage, domain, tools, commands, prompt hook |
| RPC | `./rpc` | shared | typed contract for GUI/clients |
| GUI | `./gui-experimental` | Desktop (Phase 2) | settings page (CRUD), side panel (browse/consult) |

The server part is the single source of truth. GUI and commands call the same domain logic (directly or via RPC). No state outside `<root>/experts/<name>/`.

```
Session ──@name/tool──► consult_expert ──► generate(text) ──► Antwort
Session ──/expert──────► Command ──► Lifecycle ──► Proposals ──► /expert apply ──► Datei
Desktop ──RPC──────────► experts.* ──► dieselbe Domäne
```

---

## 2. Package layout

```
plugins/experts/
├── package.json            # name, type: module, exports: "." "./server" "./rpc" "./gui-experimental"
├── tsconfig.json
├── vite.config.ts          # gui()-Preset, Phase 2
└── src/
    ├── index.ts            # Server: Plugin.define({ id: "experts", setup(ctx) })
    ├── rpc.ts              # Rpc.define(Experts)
    ├── options.ts          # ctx.options + Defaults
    ├── storage/
    │   ├── paths.ts        # root, name-Pfade, Validierung
    │   ├── atomic.ts       # temp+rename, Lock
    │   ├── expert.ts       # EXPERT.md lesen/schreiben
    │   ├── memory.ts       # memory.md parsen/serialisieren
    │   ├── archive.ts      # archive.md anhängen/lesen
    │   ├── events.ts       # events.md append-only, SHA-256
    │   └── proposals.ts    # .pending/<id>.md
    ├── domain/
    │   ├── registry.ts     # list/get/create/update/remove
    │   ├── budget.ts       # Token-Schätzung + Ranking
    │   ├── recall.ts       # wortbasierte Suche
    │   ├── consult.ts      # Experten-Antwort (read-only)
    │   └── lifecycle/
    │       ├── remember.ts
    │       ├── memorize.ts
    │       └── review.ts
    ├── prompts/
    │   ├── remember.ts     # Worker-Prompts (System+Task)
    │   ├── memorize.ts
    │   ├── review.ts
    │   └── consult.ts
    ├── integration/
    │   ├── tools.ts        # expert_list, expert_consult, expert_recall
    │   ├── commands.ts     # /expert ...
    │   ├── prompt-hook.ts  # @name
    │   ├── skill.ts        # "experts"-Skill (Katalog)
    │   └── hint.ts         # nice-to-have
    └── gui.tsx             # Phase 2
```

Loading: a directory under `.opencode/plugins/experts/` (project, loaded automatically) or globally in `~/.config/opencode/opencode.json` under `plugins` as an absolute path. A `package.json` with `name` + `exports` is required so all parts are found; without exports, the file names `server.ts` (otherwise `index.ts`), `rpc.ts`, `gui-experimental.cjs` apply.

---

## 3. Configuration

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "<pfad>/plugins/experts",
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

Defaults in code; `ctx.options` overrides. `memoryBudgetTokens` clamped to 10000–80000.

---

## 4. Data model

### 4.1 `EXPERT.md`

```md
---
title: Billing
name: billing
description: Kennt Rechnungsstellung, Zahlungsströme und Mahnwesen.
model: anthropic/claude-sonnet-5-5   # optional, sonst Session-Modell
created: 2026-12-11
updated: 2026-12-11
---

Stehende Instructions (Freitext, Markdown).
```

The frontmatter is read with a minimal YAML parser (only scalars + `null`); body = instructions. No YAML-writing round-trip needed: the frontmatter is re-serialized from a typed object, the body is preserved byte-exactly.

### 4.2 `memory.md`

```md
# Memory: Billing

## Chronos
- 2026-12-11 — Erste Session zu Rechnungsnummern.

## Notes

### Rechnungsstellung

<!-- e: id=m-0001 kind=fact saved=2026-12-11 pinned=false from=ses_abc uses=2 -->
- Rechnungen werden monatlich am 1. erzeugt.

<!-- e: id=m-0002 kind=practice saved=2026-12-11 pinned=true from=ses_abc uses=0 -->
- Beträge immer mit Währung und zwei Nachkommastellen nennen.

## Open items

<!-- e: id=o-0001 saved=2026-12-11 from=ses_abc -->
- Klären, ob Gutschriften eigene Nummernreihe bekommen.

## Waiting conversations

<!-- e: id=w-0001 saved=2026-12-11 from=ses_def -->
### Zusammenfassung
Kurze, verdichtete Zusammenfassung der Session.
```

Rules:
- Four sections, fixed order, always present (even when empty).
- Notes grouped under `### <Topic>`.
- Metadata in HTML comments; the expert does not "read" it, the engine does.
- `kind` ∈ `practice | fact | event | closed`. `uses` is incremented on recall.
- `pinned` notes and open items are protected from eviction.
- Parser: line-based, tolerant; unknown lines are preserved (lossless round-trip).

### 4.3 `archive.md`

```md
# Archive: Billing

<!-- a: id=m-0001 archived=2026-12-12 reason="nicht berührt seit 2026-12-01, nie abgerufen" kind=fact from=ses_abc -->
- Rechnungen werden monatlich am 1. erzeugt.
```

Append-only. Nothing is deleted.

### 4.4 `events.md`

```md
<!-- ev: id=ev-0001 at=2026-12-12T10:00:00Z action=memorize actor=user memory_before=sha256:… memory_after=sha256:… archive_after=sha256:… summary="2 Notes hinzugefügt, 1 archiviert" -->
```

Append-only; basis for history/undo (undo = M4).

### 4.5 Pending proposals

`<root>/experts/<name>/.pending/<proposalId>.json` + `.md` (display). The JSON contains: `id`, `name`, `action` (`remember|memorize|review`), `created`, `baseFingerprint` (SHA-256 of memory.md at creation time), `payload` (waiting-conversation text or target memory + archive access). Apply checks `baseFingerprint` against the current state (staleness protection).

---

## 5. Storage layer

- **Root:** `options.root`, expand `~`, `mkdir -p`, mode 0700.
- **Name:** `^[a-z0-9][a-z0-9-]{1,40}$`; collision-free; directory name = name.
- **Atomic:** every mutation writes `<file>.tmp` and `rename()`; lock beforehand.
- **Lock:** `<name>/.lock` with `O_CREAT|O_EXCL`, timeout 5 s, stale detection via mtime.
- **Fingerprint:** `sha256(readFile(file))` before/after every mutation, in `events.md`.
- **Errors:** missing directory → `ExpertNotFound`; invalid name → `invalid-name`; lock timeout → `Busy`.

---

## 6. Domain

### 6.1 Registry

`list()`, `get(name)`, `create({title, name?, description, instructions, model?})`, `update(name, patch)`, `remove(name)`.

- `create` validates the name (derived from the title when not given), creates the directory + `EXPERT.md` + empty `memory.md`/`archive.md`/`events.md`.
- `remove` archives the complete memory into `archive.md` and moves the directory to `<root>/.trash/<name>-<timestamp>/` (not `rm`).
- `list` returns `{name, title, description, model, noteCount, waitingCount, memoryTokens, updated}`.

### 6.2 Budget & ranking

- Tokens ≈ `ceil(chars / 4)` over notes + open items (Chronos/waiting do not count).
- `worth(note) = Wkind[kind] + Wuse·min(uses,7)/7 + Wrec·recency(saved) − Wsize·tokens(note)`
  Defaults: `Wkind = {practice: 4, fact: 3, event: 2, closed: 1}`, `Wuse = 3`, `Wrec = 2`, `Wsize = 0.5`.
- Over budget: notes ascending by `worth` into the archive, until the budget fits. Pins/open items exempt. Reason string per note: `"nicht berührt seit <Datum>, <n>-mal abgerufen"`.

### 6.3 Recall (`recall`)

Word-based, read-only over `memory.md`, `archive.md`, waiting conversations.

- Normalization: lowercase, fold diacritics, `ü↔ue`, `ä↔ae`, `ö↔oe`, `ß↔ss`; unify date forms (`12.03.2025`, `2025-03-12`, `March 2025`) and numbers (`55.000`, `55,000`, `55k`).
- Scoring: rare terms weigh more (IDF over all lines), word stems from 5 characters, cap 10 hits (max. 25).
- Hit lines carry date + source (`note|archive|conversation`).
- Hits on notes increase `uses`.

### 6.4 Consult

```
consult(name, question, modelOverride?) →
  1. expert = registry.get(name)
  2. memory = memoryStore.read(name)          # Notes + Open items + Waiting + Chronos
  3. hits = recall(question)                  # nur wenn nötig / Top-N
  4. prompt = consultPrompt(expert.instructions, memory, hits, question)
  5. text = ctx.experimental.generate.text({ model, prompt })
  6. return { text, name, title }
```

- Read-only: no write operation, no event except the `uses` increment (optional, as a `recall` event).
- Model: `expert.model ?? options.defaultModel ?? session model`.
- Nothing is persisted into the session except the tool result.

### 6.5 Lifecycle

Shared contract: **propose → approve → write**. Workers are `generate.text` calls without tools; they never write.

> **2.2.5:** `ctx.session.form` does not exist (it arrived after 2.2.5). Approval happens exclusively via
> `.pending/` + `/expert apply <id>`. No form approval in Phase 1.

**remember(name, sessionID, steering?)**
1. Load the session transcript via `ctx.session.context({sessionID})`; truncate long tool outputs (cap ~2k characters per message).
2. Secret redaction (when `redactSecrets`).
3. Worker prompt → Markdown summary + list of explicit "remember" statements (verbatim).
4. Write proposal (`.pending/<id>.json/.md`), `action=remember`, `baseFingerprint`.
5. User sees the proposal (synthetic message + path) and `/expert apply <id>` / `/expert reject <id>`.
6. Apply: append waiting conversation; archive `memory.md` beforehand (copy-on-write); event with fingerprints.
7. `waitingCount >= waitingLimit` → remember refused with a pointer to `memorize`.

**memorize(name)**
1. Read waiting conversations chronologically.
2. One worker call per conversation → ops: `add`, `update(id)`, `supersede(id)`, `close(id)`, `drop(reason)`.
3. Apply ops to the working copy; set IDs/data/provenance; "remember" statements become `pinned`.
4. Apply budget/ranking → archive candidates with reason.
5. Proposal with diff (added/changed/archived).
6. Apply: write `memory.md` + `archive.md`, archive the previous `memory.md`, event.

**review(name, depth: "wording" | "wording+archive")**
1. Read only notes + open items (Chronos/waiting untouched).
2. Worker call per topic → ops list (only notes addressed by ID).
3. Invariants: pins only reworded; update/merge must not grow the text; nothing deleted (only archived with reason).
4. Proposal → apply like memorize.

**Apply/reject**
- `/expert apply <id>`: check the fingerprint, then write atomically; remove the proposal.
- `/expert reject <id>`: remove the proposal, write nothing.
- `/expert proposals [name]`: list open proposals.

---

## 7. OpenCode integration

### 7.1 Tools (`ctx.tool.transform`, namespace `expert`)

| Tool | Input | Output | Purpose |
|---|---|---|---|
| `expert_list` | `{}` | `{experts:[{name,title,description,model}]}` | Catalog for the agent |
| `expert_consult` | `{name, question}` | `{text}` | Expert answers (read-only) |
| `expert_recall` | `{name, query, scopes?}` | `{rows:[{date,source,text}]}` | Search memory/archive |

`expert_consult` description: "Consult a persistent expert … Use `expert_list` for available names." No management via tools (deliberate, ADR 0005/A).

Promise API: `execute` is `async` and returns `Promise<Tool.Result>`; pass `context.signal` through. Input as JSON schema (no `effect` import needed).

**2.2.5 in practice:** `editor.namespace(…)` has no effect on the tool names. The effective name
comes from `tool.options.namespace`: `${namespace}_${name}`. Therefore set `options: { namespace: "expert" }`
per tool → `expert_list`, `expert_consult`, `expert_recall` (verified live).

### 7.2 Commands (`ctx.command.transform`)

One command `expert` (a real runtime command via `ctx.command.transform`); `execute({sessionID, prompt, delivery})` parses the subcommand from `prompt.text`:

```
/expert new <name> [title]     # Scaffolding
/expert list
/expert show <name>
/expert edit <name>           # schreibt Pfad in Session (Editor öffnet extern)
/expert remove <name>
/expert remember [@name] [steering]
/expert memorize <name>
/expert review <name> [wording|wording+archive]
/expert apply <proposalId>
/expert reject <proposalId>
/expert proposals [name]
/expert help
```

Errors → short message as a synthetic message; never throw an exception into the session.

### 7.3 Prompt hook (`ctx.session.hook("prompt")`)

- Recognize `@name`, only when `name` exists in the registry and does not look like a file path.
- Replace the mention with `expert:<name>` (prevents `@file` resolution) and set `event.metadata.experts = [name,…]`.
- No automatic tool execution in the hook; the agent sees the reference and calls `expert_consult`.
- On unknown name: leave unchanged (normal `@file`).

### 7.4 Skill (`ctx.skill.transform`)

Registers `experts`:

- Description: "Consult persistent experts with durable memory."
- Body: workflow (list → consult), pointer to `/expert` commands and the proposal gate; catalog **not** embedded (fetched via `expert_list`).
- `ctx.skill.reload()` after CRUD.

### 7.5 Learning hint (`hint.ts`, nice-to-have)

- Per-session `dirty` counter (messages since the last remember) in `ctx.storage`.
- When exceeded: on the next prompt, a short, non-persistent note via `session.instructions.entry.put({key:"experts.hint", value:"…"})`; remove on "remember"/new session.
- Phase 2 additionally as a `ComposerPill` in the GUI.

---

## 8. RPC contract (`rpc.ts`, `Rpc.define`)

```ts
id: "experts"
methods:
  list        {} → { experts: ExpertSummary[] }
  get         { name } → { expert, memory, archive }
  create      { title, name?, description, instructions, model? } → { name }
  update      { name, patch } → {}
  remove      { name } → {}
  remember    { name, sessionID?, steering? } → { proposalId }
  memorize   { name } → { proposalId }
  review      { name, depth } → { proposalId }
  proposals   { name? } → { proposals: ProposalSummary[] }
  apply       { proposalId } → {}
  reject      { proposalId } → {}
  consult     { name, question, sessionID? } → { text }
events:
  changed     { name }
  proposals   { name, proposalId, action }
```

Server registers with `ctx.rpc.register(Experts, { … })`. GUI uses `ctx.client.rpc(Experts)`.

---

## 9. GUI (Phase 2, Desktop)

- **Settings page** `experts`: `SettingsLayout/Section/Row`; list + form (Title, Name, Description, Instructions, Model); delete with confirmation; memory overview; proposals with apply/reject.
- **Side panel** `experts`: expert list, memory search (recall), consult input ("Question to expert"), result read-only.
- Components Solid; data via `ctx.client.rpc(Experts)`; invalidation via `events.subscribe("changed")`.
- Build with `gui()` preset, CJS bundle; `./gui-experimental`.
- Without the GUI, everything remains usable via commands.

---

## 10. Security & robustness

- **Redaction** before every `generate` call: private keys, `sk-…`, `ghp_…`, AWS keys, `*_TOKEN=…`, `.env` lines; replace hits with `[REDACTED:<kind>]`. Log the count in the event, never the content.
- **Read-only consult:** no write path, no tool capability for the worker.
- **Staleness:** apply checks `baseFingerprint`; on mismatch, refuse with a pointer to a new proposal.
- **Atomicity:** temp+rename, lock per name.
- **No deletion:** remove → `.trash`, notes → archive.
- **Limits:** transcript cap, waiting limit, budget clamp, output size per worker (~2000 tokens).
- **Paths:** root only below the configured root; name validation against traversal.

---

## 11. Test plan

**Unit**
- `memory.ts` round-trip: parse → serialize → parse, byte-stable; unknown lines stay.
- `paths.ts`: name validation, traversal defense.
- `budget.ts`: ranking order (pin/open never), budget clamp, reason strings.
- `recall.ts`: folding (`ü/ue`, date, number), IDF weighting, cap.
- `redaction.ts`: kinds, no false positives on normal text.

**Integration** (inject fake generate)
- `remember` → proposal → `apply` → waiting conversation + event.
- `memorize` → notes + budget archive → `apply`.
- `review` → pins only reworded, no text growth, nothing deleted.
- Staleness: change memory between proposal and apply → apply refused.
- Waiting limit: 20 → remember refused.

**Plugin smoke** (OpenCode)
- `/expert new billing` → files present.
- `@billing Frage` → `expert_consult` called, answer in the tool result, memory unchanged.
- `/expert list` shows usage.
- Skill `experts` loaded; `expert_list` returns the catalog.

**GUI** (Phase 2)
- Component tests for list/form; manual desktop walkthrough CRUD + apply.

---

## 12. Milestones

| M | Content | Outcome |
|---|---|---|
| **M1** | Storage, registry, commands `new/list/show/edit/remove`, empty memory | Experts can be created/managed |
| **M2** | Tools + prompt hook + skill + consult + recall | `@name` works, read-only |
| **M3** | Proposals + remember/memorize/review + budget/ranking/archive | Learning with gate |
| **M4** | Hint, history/undo, redaction hardening, docs | Maturity |
| **M5** | RPC + settings page + side panel | GUI (Desktop) |

Cut-line: M1–M3 = usable product; M4/M5 additive.

---

## 14. Implementation status

**M1 — done (2026-12-11).** Code under `plugins/experts/`:

- `src/storage/`: `paths.ts` (name/root), `atomic.ts` (temp+rename, mkdir lock), `expert.ts` (frontmatter),
  `memory.ts` (sections, counters, token estimation).
- `src/domain/registry.ts`: `list/get/create/update/remove` (remove → `<root>/.trash/`).
- `src/integration/commands.ts`: `/expert list|show|new|edit|remove|help`.
- `npm run typecheck` and `npm run smoke` green; end-to-end verified via `session.command` against 2.2.5.

**Deviation in command output:** the result goes into the session as `session.synthetic` with a
marker directive (`resume: true`). That costs a cheap model round, but it is visible and
deterministic; `resume: false` would only sit in the inbox. A GUI panel (M5, RPC) will show
results later without a model round.

**M2 — done (2026-12-11).** Code under `plugins/experts/src/`:

- `domain/recall.ts`: word-based, read-only search (folding `ü↔ue`, date/number normalization,
  word stems from 5 characters, IDF weighting, cap 10/25, sources `note|conversation|chronos|archive`).
- `domain/consult.ts`: `consultExpert` with model order `EXPERT.md` → `defaultModel` →
  session model → host default; read-only, `signal` checks, `formatModelRef`/`parseModelRef`.
- `prompts/consult.ts`: memory excerpt (budgeted, order Notes → Open → Chronos → Waiting)
  + recall hits + rules (language of the question, invent nothing, read-only).
- `integration/tools.ts`: namespace `expert` via `options.namespace`, `expert_list`/`expert_consult`/
  `expert_recall` with JSON-schema inputs; session model from `session.get`.
- `integration/prompt-hook.ts`: `@name` → `expert:<name>` + `event.metadata.experts`; unknown
  names unchanged.
- `integration/skill.ts`: skill `experts` (catalog not embedded), `ctx.skill.reload()` after CRUD.
- `index.ts` registers skill, commands, tools, prompt hook.

`npm run typecheck` and `npm run smoke` green; tools verified live in Desktop 2.2.5
(`tools.expert.list/consult/recall`; `expert_list` as the effective name).

**Next step:** M3 — proposals (`.pending/`) + `remember`/`memorize`/`review` + budget/ranking
+ archive reasons, approval via `/expert apply|reject|proposals`.

**M3 — done (2026-12-12).** Code under `plugins/experts/src/`:

- `redaction.ts`: private keys, AWS/GitHub/OpenAI/Slack tokens, JWT, bearer, `NAME=secret` lines
  → `[REDACTED:<kind>]`; `redactSecrets(text, enabled)`.
- `storage/events.ts`: `appendEvent` with SHA-256 chain (`sha=` per line), `fingerprint()`.
- `storage/proposals.ts`: `.pending/<id>.json` (`ProposalRecord`: action, summary, baseFingerprint,
  full memory text, archiveAppend, depth); `write/read/find/list/delete`.
- `storage/archive.ts`: `archiveBlock(reason, content)` (`## <date> — <reason>`), `appendArchive`.
- `storage/memory.ts`+: `parseNotes/renderNotes`, `serializeMemory/setSection/getSection`,
  `addWaitingConversation/addChronosEntry/parseWaiting/setSection`.
- `domain/budget.ts`: `worth(note)` = kind + use(min 7) + recency − size, pins protected,
  `applyBudget(memory, budget)` archives ascending by worth with reason string
  `nicht berührt seit <datum>, <n>-mal abgerufen`.
- `domain/lifecycle/ops.ts`: `applyOps` (add/update/supersede/close/drop) on the working copy;
  no deletion, `update` refuses on text growth.
- `domain/lifecycle/{shared,remember,memorize,review}.ts`: proposal flow with staleness check
  (`baseFingerprint`), waiting-limit breach, transcript cap, budget clamp.
- `prompts/worker.ts`: worker prompts + `parseOps`/`parseRemember` with warnings instead of errors.
- `integration/transcript.ts`: `session.context` → truncated USER/ASSISTANT lines
  (tool/synthetic/system parts out).
- `integration/commands.ts`: `remember|memorize|review|proposals|apply|reject` added.

`npm run typecheck`, `npm run smoke` (domain + lifecycle) and `npm run smoke:commands`
(command wiring with stub context) green.

**M4 — done (2026-12-12).** Code under `plugins/experts/src/`:

- `redaction.ts`: 11 rules with per-rule `build` callback (assignment rules keep
  key and separator verbatim, rotating only the value); `generate.ts`
  (`redactedGenerate`/`redactionNote`) is the central guard — both call sites run
  through it, a bypass is not possible. The count goes only into command output/tool metadata,
  never the content.
- `integration/hint.ts`: `createHintController` counts user messages per session in the
  plugin storage (`experts.hint.<sessionID>`, threshold `hintAfter`, clamp 0–100) and sets the
  hint as instructions entry `experts.hint` (`session.instructions.entry.put/remove`);
  storage/instructions errors are swallowed. `hint.onClean` (after `remember`) removes it.
- `storage/history.ts`: `takeSnapshot` (MAX 20, oldest are discarded on write),
  `snapshotSummary`; `undo` verifies `fingerprint(memory) === meta.after`, otherwise
  `ExpertError("stale")` — newer hand edits are never silently discarded. The snapshot is
  consumed on success.
- `/expert history|undo` command.

`npm run typecheck`, `npm run smoke` and `npm run smoke:commands` green.

**M5 — done (2026-12-12).** RPC + GUI:

- `src/rpc.ts`: PURE shared contract — 12 methods (`list`/`get`/`create`/`update`/`remove`/
  `remember`/`memorize`/`review`/`proposals`/`apply`/`reject`/`consult`), 2 events (`changed`,
  `proposals`), DTOs + JSON schemas; `EventObjectSchema` (index signature) for event schemas, since the
  host requires the literal `type: "object"`.
- `src/integration/rpc.ts`: `createRpcHandlers(ctx, options, emit)` factory; handlers accept
  `unknown` and cast internally to DTOs. All `consult`/`remember`/`memorize` run through
  `redactedGenerate`.
- `src/index.ts`: registers via `ctx.rpc.register(Experts, handlers)`; dispose via
  `registration.dispose()`.
- `src/gui.tsx`: Solid GUI — settings page (id `experts`) + side panel (region `side`);
  English labels; only host primitives (`ctx.ui.Markdown`, `ctx.dialogs.confirm`,
  `ctx.toast.show`); invalidation via `events.on("changed"/"proposals")`.
- Build: `package.json` exports `./rpc` + `./gui-experimental`; `vite.config.ts` (`gui()` preset);
  dev deps `solid-js`, `vite` (≥6, peer of `@opencode/plugin`), `vite-plugin-solid`.

`npm run typecheck`, `npm run build` (→ `dist/gui-experimental.cjs`), `npm run smoke` and
`npm run smoke:commands` green. All milestones M1–M5 are built.

---

## 13. Open points (to clarify during the build, no blockers)

1. Argument format of `prompt.text` for `/expert new billing Hallo` — test empirically.
2. Exact `session.context` message shape (roles, tool parts) for transcript cap.
3. `experimental.idle` payload for the learning hint.
4. Whether global `plugins` entries need an app restart in Desktop 2.2.5.
5. Default model of `experimental.generate.text` without `model` (we set it explicitly).
6. `ctx.skill.transform` + `reload()` after CRUD (planned: yes).
7. GUI: `./gui-experimental` as a prebuilt CJS bundle (`@opencode/plugin/gui/vite`), Phase 2.