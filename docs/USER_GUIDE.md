# Experts — User Guide

Persistent, consultable experts with memory for OpenCode. Target runtime: **OpenCode Desktop 2.2.5**.
Plugin code: `plugins/experts/`.

---

## 1. What are experts?

An expert is a **dormant unit of knowledge**: its own definition (`EXPERT.md`) and its own
persistent `memory.md`. It does not become active automatically. Whenever you or the agent
ask it a question, it is **consulted read-only**:

- The expert answers from **its definition and its memory** (its own model call).
- The session is not changed, nothing is stored.
- Multiple experts per session are possible.

Experts are **not** an agent. They do not change the model of the session, they do not swap tools, and
they do not alter anything in the project.

---

## 2. Installation

### 2.1 Set up the plugin

In `~/.config/opencode/opencode.json` (global) or `<projekt>/opencode.json`:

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

Alternatively, place the plugin directory under `<projekt>/.opencode/plugins/experts/` — then it
loads automatically.

**Restart the app or the server afterwards.**

### 2.2 Options

| Option | Default | Meaning |
|---|---|---|
| `root` | `~/.local/share/opencode/experts` | Storage location for experts. Global directory, one folder per expert. |
| `memoryBudgetTokens` | `20000` | Token budget for the memory excerpt when consulting. |
| `waitingLimit` | `20` | Max. number of waiting conversations. `remember` aborts with a hint pointing to `memorize` when reached. |
| `defaultModel` | `null` | Model for consult when neither an expert nor a session sets one. Format: `provider/model`. |
| `redactSecrets` | `true` | Secret redaction before model calls while learning (`remember`/`memorize`/`review`). |
| `hintAfter` | `6` | User messages since the last `remember` after which the learning hint appears. `0` disables it; clamped to 0–100. |

### 2.3 Verify

Run `/expert list` in the composer. Without experts:

```
Noch keine Experten. Lege einen an mit /expert new <name> [title].
```

The `experts` skill and the tools `expert_list`, `expert_consult`, `expert_recall` appear
in the tool lists after the restart.

---

## 3. Creating experts

```
/expert new <name> [title]
```

Examples:

```
/expert new billing Billing
/expert new rechnungsstellung "Rechnungsstellung & Mahnwesen"
```

Without a title, the name becomes the title. The name is derived automatically from the title if it
is omitted. Valid: `a–z`, `0–9`, `-`, 2–41 characters, must start alphanumerically (e.g. `rechnungsstellung-mahnwesen`).

Afterwards:

```
/expert show billing        # Übersicht
/expert edit billing        # zeigt den Pfad der EXPERT.md (extern öffnen/editieren)
/expert list                # alle Experten mit Füllstand
/expert remove billing      # verschiebt nach <root>/.trash/<name>-<Zeitstempel>/
```

**Nothing is deleted.** `remove` only moves into the trash.

### 3.1 EXPERT.md

```markdown
---
title: Billing
name: billing
description: Kennt Rechnungsstellung, Zahlungsströme und Mahnwesen.
model: anthropic/claude-sonnet-5-5   # optional
created: 2026-12-11
updated: 2026-12-11
---
Stehende Instructions des Experten (Freitext).
```

- `description`: short text, appears in `expert_list`.
- `instructions`: instructions that always feed into the consult prompt input.
- `model`: optional, overrides the session model and `defaultModel`. Format `provider/model`.

---

## 4. Consulting

### 4.1 Via `@name` in the prompt

Write in the composer, e.g.:

```
@billing Wie lauft das Mahnwesen und wann wird eskaliert?
```

The prompt hook recognizes `@billing` only if `billing` is an existing expert, and replaces
the text with `expert:billing`. The agent recognizes the reference and calls `expert_consult`.
Unknown names remain unchanged (retaining `@file` semantics).

**Note:** `@billing` only works if an expert with this name exists. Check with
`/expert list`.

### 4.2 Via tool

The agent can also consult directly:

- `expert_list` — catalog of all experts (name, title, description, model, usage).
- `expert_consult({ name, question })` — asks the expert. Read-only.
- `expert_recall({ name, query, scopes?, limit? })` — targeted search in memory/archive.

Use `expert_list` first when the name is unclear. Don't guess names.

### 4.3 Model selection

Order:

1. `model` in the expert's `EXPERT.md`
2. `defaultModel` in the plugin option
3. Session model
4. Host default

An invalid `model` in `EXPERT.md` (e.g. without `provider/`) leads to an error message in
the tool output — deliberately no silent fallback.

### 4.4 What the expert sees

When consulting, the expert only gets:

- its definition + instructions,
- a **truncated** memory excerpt (Notes → Open items → Chronos → Waiting),
- the most relevant recall findings,
- your question.

The session, files, and tools are invisible to it. It answers in the language of the question,
mentions date/source as needed, and explicitly states when a piece of information is missing from the memory.
It never claims to have stored anything.

---

## 5. Memory

`memory.md` has four fixed sections:

```
# Memory: Billing

## Chronos
- 2025-03-12 — Erste Sitzung

## Notes
### Mahnwesen
<!-- e: id=m-1 kind=practice uses=3 saved=2025-03-12 -->
- Mahnungen laufen über SAP; Eskalation nach 30 Tagen.

## Open items
<!-- e: id=o-1 kind=event uses=0 saved=2025-04-02 -->
- Klärung mit Steuerberatung offen.

## Waiting conversations
### Sitzung vom 10.04.2025
Kunde fragt nach Rechnungsstellung im Ausland.
```

**Currently (M3):** The plugin writes `memory.md`/`archive.md` exclusively through the
approval gate (see section 6). If you edit the files by hand, the expert reads them immediately
— an in-flight proposal will then be rejected as stale on apply (fingerprint check).

Markers:

- `<!-- e: id=m-1 kind=practice uses=3 saved=2025-03-12 -->` — note, readable for recall.
  `kind`: `practice | fact | event | closed`; `pin=true` protects against budget eviction.
- `### Überschrift` — topic or waiting conversation.
- `## Chronos` — lines starting with `- ` (date at the beginning preferred).

`archive.md` is the exit list: what has left the memory, each with date and reason
(`## 2026-03-12 — nicht berührt seit 2020-01-01, 0-mal abgerufen`). Nothing is ever deleted.

---

## 6. Learning (proposal → approval → writing)

Learning is **always two-stage**: a worker call produces a proposal, you approve it, the
system writes. Nothing is ever stored silently.

### 6.1 The commands

```
/expert remember @<name> [Hinweis]     Session als Waiting Conversation vorschlagen
/expert memorize <name>                Waiting Conversations zu Notes verdichten
/expert review <name> [wording|wording+archive]   Notes glätten
/expert proposals [name]               offene Vorschläge anzeigen
/expert apply <id>                     Vorschlag schreiben
/expert reject <id>                    Vorschlag verwerfen
/expert history <name>                Snapshots eines Experten anzeigen
/expert undo <name> [snapshotId]     letzten (oder benannten) Schreibzug zurückrollen
```

**`remember`** summarizes the current session (transcript, via model, truncated and redacted with
`redactSecrets`) and proposes a new waiting conversation + chronos entry.
Optional `[Hinweis]` steers the worker (e.g. `/expert remember @billing nur die
Mahnregeln`). When `waitingLimit` is reached, `remember` aborts with the hint to run `memorize`
first.

**`memorize`** condenses up to 10 waiting conversations into notes (`add`/`update`/`supersede`/
`close`/`drop` ops), keeping the `memoryBudgetTokens` budget in mind (least-worthwhile notes
move to the archive with a reason, `pin=true` stays) and empties the processed conversations.
Surplus conversations remain open.

**`review`** smooths existing notes: rephrase, never lengthen, never delete. Deep
`wording` (default) only allows updates/closing; `wording+archive` additionally `drop` with reason.

### 6.2 Approval

Every command ends with a proposal ID, e.g.:

```
Vorschlag remember-billing-2026-12-12T10-00-00-a1b2c3 erstellt (remember für billing).
Nichts gespeichert. Prüfen mit /expert proposals, dann:
  /expert apply remember-billing-2026-12-12T10-00-00-a1b2c3   schreibt die Änderungen
  /expert reject remember-billing-2026-12-12T10-00-00-a1b2c3  verwirft den Vorschlag
```

- `apply` first checks whether `memory.md` has changed since the proposal (e.g. edited by hand).
  If so: **stale** — generate a new proposal, the old one becomes void.
- `apply` writes atomically: `memory.md`, optionally `archive.md`, entry in `events.md`
  (SHA-256 chain), then the proposal is removed.
- `reject` only removes the proposal. Nothing is written.
- `proposals` shows all open proposals with ID, action, expert, and summary.

Proposals are stored as JSON under `<root>/<name>/.pending/` and are human-readable/editable
(the `memory` file inside is the complete new state).

### 6.3 What never happens

- No silent writing — every change requires `apply`.
- No deleting — `drop`/`close`/budget always move with a reason into `archive.md`.
- Pins (`pin=true`) are never archived by the budget.
- `update` ops must not lengthen text (eviction protection); growing proposals are
  accepted as a warning, not written.

### 6.4 Learning hint

After a while without `remember`, the plugin reminds you: if a session has left more than
`hintAfter` user messages since the last time, the next prompt gets a
non-persistent hint appended (`session.instructions.entry.put({ key: "experts.hint", … })`).
The counter is kept per session in the plugin storage (`experts.hint.<sessionID>`).

- `remember` (and a new session) clears the hint again
  (`session.instructions.entry.remove`).
- If storage or instructions fails, the plugin swallows the error — the hint
  never blocks a session.

### 6.5 History and undo

Every apply first writes a snapshot of `memory.md` to
`<root>/<name>/.history/<id>.md` (+ `index.json`, max. 20 snapshots, older ones are discarded
on write).

```
/expert history <name>            Snapshots auflisten (ID, Aktion, Datum)
/expert undo <name> [snapshotId]  letzten oder benannten Snapshot wiederherstellen
```

- `undo` first checks whether the live memory still matches the snapshot's `after`
  fingerprint. If new changes have crept in since the write (e.g. a hand edit), the plugin
  refuses with a hint — it never silently discards newer changes.
- A successful `undo` restores the state before the write, reports
  "restored" and consumes the snapshot.

---

## 7. Recall

`expert_recall` is word-based, read-only and normalizes:

- Umlauts/diacritics (`ü↔ue`, `ä↔ae`, `ö↔oe`, `ß↔ss`)
- Date formats (`12.03.2025`, `2025-03-12`, `März 2025`)
- Numbers (`55.000`, `55,000`, `55k` → `55000`)
- Word stems from 5 characters; rare terms weigh more (IDF), hits limited (default 10, max. 25)

`scopes` limits the search: `notes`, `open`, `waiting`, `chronos`, `archive` (default: all).

Output format:

```
1 von 1 Treffer(n) für "Mahnung" bei smoke-live:
  2025-03-12 · Note [m-1] · Mahnwesen — - Mahnungen laufen über SAP; Eskalation nach 30 Tagen.
```

`expert_recall` is deliberately read-only: it does **not** increment `uses`
counters. The `uses` values in the
markers stay as they are, and only feed into the budget ranking at `memorize`.

---

## 8. GUI (OpenCode Desktop)

Alongside the commands and tools, the plugin offers two GUI surfaces: a
**settings page** and a **side panel**. Both speak the same RPC contract
(12 methods, 2 events); the labels are in English.

### 8.1 Settings page

The settings page (id `experts`) manages experts, memory, and proposals:

- **Experts** — list of all experts with usage (notes, open items, waiting,
  chronos, tokens).
- **Form** — Title, Name, Description, Instructions and Model (optional) for
  creating or editing.
- **Delete** — removes the expert after confirmation (like `/expert remove`:
  move into the trash, no final deletion).
- **Memory overview** — `memory.md` and `archive.md` in raw format.
- **Proposals** — open proposals with **Apply** / **Reject**.

### 8.2 Side panel

The side panel (region `side`) is the read-only access during an in-flight call:

- **Experts** — list; click selects the expert.
- **Recall** — searches memory and archive (word-based, like `expert_recall`).
- **Consult** — enter a question; the answer is rendered read-only as Markdown.

### 8.3 Notes

- The GUI is additive: without it, everything remains usable via the commands (§3–§7) and tools
  (§4.2).
- The bundle is built from `src/gui.tsx` via the `gui()` Vite preset
  → `dist/gui-experimental.cjs` (export `./gui-experimental`).

---

## 9. Limits and troubleshooting

| Symptom | Cause | Solution |
|---|---|---|
| `/expert …` unknown | plugin not loaded / app not restarted | check the `plugins` entry, restart the app |
| `@billing` stays in the prompt | no expert with this name | `/expert list`, if needed `/expert new billing` |
| `@billing.md` not replaced | looks like a file (deliberate) | file reference stays a file reference |
| `Konsultation fehlgeschlagen: Free usage limit…` | provider model limit | subscription or own model in `defaultModel`/`EXPERT.md` |
| `Modell "…" ist ungültig` | `model` without `provider/` | fix in `EXPERT.md` |
| tool `expert_*` missing | app not restarted | restart the app |
| skill `experts` missing | `ctx.skill.reload()` failed | restart the app, check `~/.local/share/opencode/experts` |
| name invalid | special characters/length | specify names manually, e.g. `/expert new mein-experte` |

**Security/privacy:** experts are stored locally under `~/.local/share/opencode/experts/`. Consult
calls send definition + memory excerpt to the selected model (same confidentiality as the
session itself). No automatic upload, no cloud storage.

---

## 10. Developing

```bash
cd plugins/experts
npm install
npm run typecheck
npm run smoke
npm run smoke:commands
```

- `npm run typecheck` — TypeScript, strict.
- `npm run smoke` — domain, recall, prompt hook, consult with fake-generate against temp root.
- `npm run smoke:commands` — command wiring (`/expert …` incl. lifecycle) with stub context.
- End-to-end in Desktop: restart the app, `/expert new …`, `@name …`, `/expert list`,
  `/expert remember @name` → `/expert proposals` → `/expert apply <id>`.

Further documentation: [README](../plugins/experts/README.md), [SPEC](./SPEC.md),
[VERIFY](./VERIFY.md), [CONTEXT](../CONTEXT.md), ADRs under [docs/adr](./adr/).