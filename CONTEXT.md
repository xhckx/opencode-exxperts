# OpenCode Experts

An OpenCode V2 plugin that transfers the exxperts concept ("Rooms" as persistent AI colleagues
with approval-gated memory). Here, rooms are called **experts**.

## Language

**Expert**:
A persistent unit of knowledge with its own identity and durable, human-approved memory,
consulted by reference within sessions.
_Avoid_: room, agent, chat

**Session**:
An OpenCode conversation in which one or more experts are referenced. The session keeps its own
identity and its model.
_Avoid_: conversation, thread, room

**Consult**:
A read-only query of an expert from within a session. The expert answers itself; its answer flows
into the session context as a tool result.
_Avoid_: delegation, chat, handoff

**Memory**:
A durable, human-approved knowledge file of an expert. It is only changed via the lifecycle
workflows, never silently.
_Avoid_: context, cache, history

**Waiting conversation**:
A stored but not yet condensed session summary in memory. A buffer between `remember` and
`memorize`.

## Storage

A global directory per expert under `~/.local/share/opencode/experts/` (XDG data directory,
because memory grows). Definition and memory live together:

```
~/.local/share/opencode/experts/<name>/
├── EXPERT.md      # Identity
├── memory.md      # Chronos · Notes · Open items · Waiting conversations
├── archive.md     # what memory has left, with a reason
└── events.md      # write history with SHA-256 fingerprints
```

`EXPERT.md` (YAML frontmatter + body):

```yaml
---
title: Billing
name: billing
description: Kennt Rechnungsstellung, Zahlungsströme und Mahnwesen.
model: anthropic/claude-sonnet-5-5   # optional; else session model
created: 2026-12-11
---
Standing instructions of the expert (free text).
```

`memory.md` (four fixed sections):

- **Chronos** — a compact temporal spine of the expert's history.
- **Notes** — durable knowledge, grouped by topic. Each note carries id, storage date, pin,
  origin session.
- **Open items** — open loops that are carried forward.
- **Waiting conversations** — stored, not yet condensed summaries (newest last).

## Memory lifecycle

Explicit, user-triggered, never silent. Every step: **worker proposes → human approves → system
writes**.

- **remember** — session → proposal of a summary → approval → waiting conversation. Warns when
  the buffer approaches the limit (20).
- **memorize** — waiting conversations chronologically → notes (add/update/supersede, close open
  points, or let them go) → approval.
- **review** — condense/tidy notes, move what is done into the archive → approval.

**Memory budget** (full exxperts model): default 20,000 tokens, configurable 10,000–80,000,
measured against notes + open items. When exceeded, the least valuable notes migrate into the
archive, with a reason; pins and open items never migrate. Ranking follows four factors: note
type (working style > fact > event), recall frequency, recency, size. Nothing is deleted — the
archive is the only exit, and every line carries its reason.

**Recall:** the expert can search its memory, its archive and its stored sessions read-only when
a question cannot be answered from the notes. Reading writes nothing back.

## Consult

- **Trigger:** `@name` in the input (prompt hook) + the `consult_expert` tool, which the agent
  may also call on its own when an expert fits (auto-invoke).
- **Execution:** isolated `generate` call with instructions + memory + the expert's question.
  Read-only by construction. The session then carries on; the answer comes back as a tool
  result.
- **Model:** session model, unless `EXPERT.md` sets `model`.
- Multiple experts per session allowed. Memory load is lazy (only on reference).

## Management

Phase 1 — server part (runs in TUI **and** Desktop):

```
/expert new <name> [title]   # Scaffolding: title, description, instructions
/expert list            # all experts + memory usage
/expert show <name>     # EXPERT.md + memory overview
/expert edit <name>     # opens EXPERT.md
/expert remove <name>   # confirmation; memory → archive, not delete
/expert remember [@name]
/expert memorize <name>
/expert review <name>
```

`EXPERT.md` stays plain Markdown and hand-editable.

Phase 2 — GUI part (OpenCode Desktop only, `@opencode/plugin/gui`), over the same RPC contract:

- **Settings page** `Settings → Experts`: list, create, edit, delete (CRUD).
- **Side panel**: browse/consult during a session.

The GUI API is experimental and may change between releases — consciously accepted.

## Nice-to-have

The session may signal that it is time to learn (analogous to exxperts' context meter / "time to
sort"). Low priority, no automatic saving.

## Decisions

- **Consult instead of agent switch** (2026-12-11): experts are consulted on demand, not
  adopted as an active agent. Reason: multiple experts per session, lazy memory load, no model
  switch. An optional subagent "deep dive" remains possible later.
- **One global directory per expert** (2026-12-11): definition and memory together under one
  global root, no project scope. Reason: simplest model; experts are personal. Price: not
  shareable per Git — consciously accepted.
- **Explicit memory lifecycle** (2026-12-11): learning is user-triggered, never silent.
  remember/memorize/review stay separate.
- **Consult = own model call** (2026-12-11): the expert answers itself (isolated `generate`),
  read-only. Memory injection stays a later cost tuner.
- **Full memory model** (2026-12-11): chronos · notes · open items · waiting, plus budget,
  ranking-based eviction, archive reasons, recall counters. Maximum fidelity to exxperts; higher
  effort accepted.
- **Model choice** (2026-12-11): worker and consult use the session model; `EXPERT.md` can
  override with its own `model`.
- **Management: commands + CRUD GUI** (2026-12-11): commands first; GUI additive in phase 2.
  Desktop-only, experimental.
- **GUI surfaces: settings + panel** (2026-12-11): settings page for CRUD, side panel for
  browse/consult.
