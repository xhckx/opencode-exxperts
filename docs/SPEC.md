# OpenCode Experten — Implementierungsplan (Phase 1)

Status: Entwurf · Stand 2026-12-11
Ziel-Runtime: **OpenCode Desktop 2.2.5** (gebündelte CLI `v2.2.5`), SDK `@opencode/plugin@2.2.5`
Grundlage: [CONTEXT.md](../CONTEXT.md), [ADR 0001–0005](./adr/), [VERIFY.md](./VERIFY.md)

Ziel: Ein OpenCode-V2-Plugin, das Experten als persistente, konsultierbare Wissenseinheiten mit genehmigungsgesteuertem Memory bereitstellt.

---

## 1. Architektur-Überblick

Ein Plugin-Paket mit drei Parts:

| Part | Export | Läuft in | Aufgabe |
|---|---|---|---|
| Server | `.` / `./server` | OpenCode-Server | Storage, Domäne, Tools, Commands, Prompt-Hook |
| RPC | `./rpc` | geteilt | typisierter Vertrag für GUI/Clients |
| GUI | `./gui-experimental` | Desktop (Phase 2) | Settings-Page (CRUD), Side-Panel (Browse/Consult) |

Der Server-Part ist die einzige Quelle der Wahrheit. GUI und Commands rufen dieselbe Domänenlogik (direkt bzw. über RPC). Kein Zustand außerhalb von `<root>/experts/<name>/`.

```
Session ──@name/tool──► consult_expert ──► generate(text) ──► Antwort
Session ──/expert──────► Command ──► Lifecycle ──► Proposals ──► /expert apply ──► Datei
Desktop ──RPC──────────► experts.* ──► dieselbe Domäne
```

---

## 2. Paket-Layout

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

Laden: Verzeichnis unter `.opencode/plugins/experts/` (Projekt, lädt automatisch) oder global in `~/.config/opencode/opencode.json` unter `plugins` als absoluter Pfad. `package.json` mit `name` + `exports` nötig, damit alle Parts gefunden werden; ohne Exports gelten die Dateinamen `server.ts` (sonst `index.ts`), `rpc.ts`, `gui-experimental.cjs`.

---

## 3. Konfiguration

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/Users/andre.haucke/aidev/opencode-experts/plugins/experts",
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

Defaults im Code; `ctx.options` überschreibt. `memoryBudgetTokens` auf 10000–80000 klemmen.

---

## 4. Datenmodell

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

Frontmatter wird mit einem minimalen YAML-Parser gelesen (nur Skalare + `null`); Body = Instructions. Kein YAML-schreibendes Round-Trip nötig: Frontmatter wird aus einem typisierten Objekt neu serialisiert, Body byte-genau erhalten.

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

Regeln:
- Vier Sektionen, feste Reihenfolge, immer vorhanden (auch leer).
- Notes nach `### <Topic>` gruppiert.
- Metadaten in HTML-Kommentaren; der Experte "liest" sie nicht mit, die Engine schon.
- `kind` ∈ `practice | fact | event | closed`. `uses` wird bei Recall hochgezählt.
- `pinned` Notes und Open items sind vor Verdrängung geschützt.
- Parser: zeilenbasiert, tolerant; unbekannte Zeilen bleiben erhalten (Round-Trip ohne Verlust).

### 4.3 `archive.md`

```md
# Archive: Billing

<!-- a: id=m-0001 archived=2026-12-12 reason="nicht berührt seit 2026-12-01, nie abgerufen" kind=fact from=ses_abc -->
- Rechnungen werden monatlich am 1. erzeugt.
```

Append-only. Nichts wird gelöscht.

### 4.4 `events.md`

```md
<!-- ev: id=ev-0001 at=2026-12-12T10:00:00Z action=memorize actor=user memory_before=sha256:… memory_after=sha256:… archive_after=sha256:… summary="2 Notes hinzugefügt, 1 archiviert" -->
```

Append-only; Basis für History/Undo (Undo = M4).

### 4.5 Pending Proposals

`<root>/experts/<name>/.pending/<proposalId>.json` + `.md` (Anzeige). JSON enthält: `id`, `name`, `action` (`remember|memorize|review`), `created`, `baseFingerprint` (SHA-256 von memory.md beim Erzeugen), `payload` (Waiting-Conversation-Text bzw. Ziel-Memory + Archiv-Zugänge). Apply prüft `baseFingerprint` gegen aktuellen Stand (Staleness-Schutz).

---

## 5. Storage-Schicht

- **Root:** `options.root`, `~` expandieren, `mkdir -p`, Modus 0700.
- **Name:** `^[a-z0-9][a-z0-9-]{1,40}$`; kollisionsfrei; Verzeichnisname = Name.
- **Atomar:** jede Mutation schreibt `<file>.tmp` und `rename()`; vorher Lock.
- **Lock:** `<name>/.lock` mit `O_CREAT|O_EXCL`, Timeout 5 s, Stale-Erkennung über mtime.
- **Fingerprint:** `sha256(readFile(file))` vor/nach jeder Mutation, in `events.md`.
- **Fehler:** fehlendes Verzeichnis → `ExpertNotFound`; ungültiger Name → `invalid-name`; Lock-Timeout → `Busy`.

---

## 6. Domäne

### 6.1 Registry

`list()`, `get(name)`, `create({title, name?, description, instructions, model?})`, `update(name, patch)`, `remove(name)`.

- `create` validiert den Namen (aus dem Titel ableiten, wenn nicht gegeben), legt Verzeichnis + `EXPERT.md` + leeres `memory.md`/`archive.md`/`events.md` an.
- `remove` archiviert das komplette Memory in `archive.md` und legt das Verzeichnis nach `<root>/.trash/<name>-<timestamp>/` (nicht `rm`).
- `list` liefert `{name, title, description, model, noteCount, waitingCount, memoryTokens, updated}`.

### 6.2 Budget & Ranking

- Tokens ≈ `ceil(chars / 4)` über Notes + Open items (Chronos/Waiting zählen nicht).
- `worth(note) = Wkind[kind] + Wuse·min(uses,7)/7 + Wrec·recency(saved) − Wsize·tokens(note)`
  Defaults: `Wkind = {practice: 4, fact: 3, event: 2, closed: 1}`, `Wuse = 3`, `Wrec = 2`, `Wsize = 0.5`.
- Über Budget: Notes aufsteigend nach `worth` ins Archiv, bis Budget passt. Pins/Open items ausgenommen. Grund-String pro Note: `"nicht berührt seit <Datum>, <n>-mal abgerufen"`.

### 6.3 Recall (`recall`)

Wortbasiert, read-only über `memory.md`, `archive.md`, Waiting Conversations.

- Normalisierung: lowercase, Diakritika falten, `ü↔ue`, `ä↔ae`, `ö↔oe`, `ß↔ss`; Datumsformen (`12.03.2025`, `2025-03-12`, `March 2025`) und Zahlen (`55.000`, `55,000`, `55k`) vereinheitlichen.
- Scoring: seltene Terme wiegen mehr (IDF über alle Zeilen), Wortstämme ab 5 Zeichen, Cap 10 Treffer (max. 25).
- Trefferzeilen tragen Datum + Quelle (`note|archive|conversation`).
- Treffer auf Notes erhöhen `uses`.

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

- Read-only: keine Schreiboperation, kein Event außer `uses`-Inkrement (optional, als `recall`-Event).
- Modell: `expert.model ?? options.defaultModel ?? session model`.
- Nichts wird in die Session persistiert außer dem Tool-Result.

### 6.5 Lifecycle

Gemeinsamer Vertrag: **propose → approve → write**. Workers sind `generate.text`-Calls ohne Tools; sie schreiben nie.

> **2.2.5:** `ctx.session.form` existiert nicht (kam nach 2.2.5). Genehmigung läuft ausschließlich über
> `.pending/` + `/expert apply <id>`. Kein Form-Approval in Phase 1.

**remember(name, sessionID, steering?)**
1. Session-Transkript via `ctx.session.context({sessionID})` laden; lange Tool-Outputs kürzen (Cap ~2k Zeichen je Nachricht).
2. Secret-Redaction (wenn `redactSecrets`).
3. Worker-Prompt → Markdown-Zusammenfassung + Liste expliziter „merke dir"-Aussagen (wörtlich).
4. Proposal schreiben (`.pending/<id>.json/.md`), `action=remember`, `baseFingerprint`.
5. Nutzer zeigt Vorschlag (Synthetic-Message + Pfad) und `/expert apply <id>` / `/expert reject <id>`.
6. Apply: Waiting Conversation anhängen; `memory.md` vorher archivieren (copy-on-write); Event mit Fingerprints.
7. `waitingCount >= waitingLimit` → remember verweigert mit Hinweis auf `memorize`.

**memorize(name)**
1. Waiting Conversations chronologisch lesen.
2. Je Conversation ein Worker-Call → Ops: `add`, `update(id)`, `supersede(id)`, `close(id)`, `drop(reason)`.
3. Ops auf Arbeitskopie anwenden; IDs/Daten/Provenienz setzen; „merke dir"-Aussagen werden `pinned`.
4. Budget/Ranking anwenden → Archiv-Kandidaten mit Grund.
5. Proposal mit Diff (hinzugefügt/geändert/archiviert).
6. Apply: `memory.md` + `archive.md` schreiben, vorherige `memory.md` archivieren, Event.

**review(name, depth: "wording" | "wording+archive")**
1. Nur Notes + Open items lesen (Chronos/Waiting unangetastet).
2. Pro Topic Worker-Call → Ops-Liste (nur per ID adressierte Notes).
3. Invarianten: Pins nur umformulieren; Update/Merge darf Text nicht vergrößern; nichts löschen (nur archivieren mit Grund).
4. Proposal → Apply wie memorize.

**Apply/Reject**
- `/expert apply <id>`: Fingerprint prüfen, dann atomar schreiben; Proposal entfernen.
- `/expert reject <id>`: Proposal entfernen, nichts schreiben.
- `/expert proposals [name]`: offene Proposals listen.

---

## 7. OpenCode-Integration

### 7.1 Tools (`ctx.tool.transform`, Namespace `expert`)

| Tool | Input | Output | Zweck |
|---|---|---|---|
| `expert_list` | `{}` | `{experts:[{name,title,description,model}]}` | Katalog für den Agenten |
| `expert_consult` | `{name, question}` | `{text}` | Experte antwortet (read-only) |
| `expert_recall` | `{name, query, scopes?}` | `{rows:[{date,source,text}]}` | Memory/Archiv durchsuchen |

`expert_consult`-Beschreibung: „Konsultiere einen persistenten Experten … Nutze `expert_list` für verfügbare Namen." Kein Management über Tools (bewusst, ADR 0005/A).

Promise-API: `execute` ist `async` und liefert `Promise<Tool.Result>`; `context.signal` weiterreichen. Input als JSON-Schema (kein `effect`-Import nötig).

**2.2.5-Praxis:** `editor.namespace(…)` hat keinen Effekt auf die Tool-Namen. Der effektive Name
entsteht aus `tool.options.namespace`: `${namespace}_${name}`. Deshalb `options: { namespace: "expert" }`
je Tool setzen → `expert_list`, `expert_consult`, `expert_recall` (live geprüft).

### 7.2 Commands (`ctx.command.transform`)

Ein Command `expert` (echter Runtime-Command via `ctx.command.transform`); `execute({sessionID, prompt, delivery})` parst den Subcommand aus `prompt.text`:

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

Fehler → kurze Meldung als Synthetic-Message; nie Exception in die Session werfen.

### 7.3 Prompt-Hook (`ctx.session.hook("prompt")`)

- `@name` erkennen, nur wenn `name` in der Registry existiert und nicht wie ein Dateipfad aussieht.
- Mention durch `expert:<name>` ersetzen (verhindert `@file`-Auflösung) und `event.metadata.experts = [name,…]` setzen.
- Keine automatische Tool-Ausführung im Hook; der Agent sieht den Verweis und ruft `expert_consult`.
- Bei unbekanntem Namen: unverändert lassen (normales `@file`).

### 7.4 Skill (`ctx.skill.transform`)

Registriert `experts`:

- Beschreibung: „Konsultiere persistente Experten mit durablem Memory."
- Body: Workflow (list → consult), Hinweis auf `/expert`-Commands und Proposal-Gate; Katalog **nicht** eingebettet (wird über `expert_list` geholt).
- `ctx.skill.reload()` nach CRUD.

### 7.5 Lern-Hinweis (`hint.ts`, nice-to-have)

- Pro Session `dirty`-Zähler (Nachrichten seit letztem remember) in `ctx.storage`.
- Bei Überschreitung: beim nächsten Prompt eine kurze, nicht-persistente Notiz via `session.instructions.entry.put({key:"experts.hint", value:"…"})`; bei „remember"/neuer Session entfernen.
- Phase 2 zusätzlich als `ComposerPill` in der GUI.

---

## 8. RPC-Vertrag (`rpc.ts`, `Rpc.define`)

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

Server registriert mit `ctx.rpc.register(Experts, { … })`. GUI nutzt `ctx.client.rpc(Experts)`.

---

## 9. GUI (Phase 2, Desktop)

- **Settings-Page** `experts`: `SettingsLayout/Section/Row`; Liste + Formular (Title, Name, Description, Instructions, Model); Delete mit Bestätigung; Memory-Überblick; Proposals mit Apply/Reject.
- **Side-Panel** `experts`: Expertenliste, Memory-Suche (Recall), Consult-Eingabe („Frage an Experten"), Ergebnis read-only.
- Komponenten Solid; Daten über `ctx.client.rpc(Experts)`; Invalidierung über `events.subscribe("changed")`.
- Build mit `gui()`-Preset, CJS-Bundle; `./gui-experimental`.
- Ohne GUI bleibt alles über Commands nutzbar.

---

## 10. Sicherheit & Robustheit

- **Redaction** vor jedem `generate`-Call: Private Keys, `sk-…`, `ghp_…`, AWS-Keys, `*_TOKEN=…`, `.env`-Zeilen; Treffer durch `[REDACTED:<art>]` ersetzen. Anzahl im Event loggen, nie Inhalt.
- **Read-only Consult:** kein Schreibpfad, keine Tool-Fähigkeit beim Worker.
- **Staleness:** Apply prüft `baseFingerprint`; bei Abweichung ablehnen mit Hinweis auf neues Proposal.
- **Atomarität:** temp+rename, Lock pro Name.
- **Kein Löschen:** remove → `.trash`, Notizen → Archiv.
- **Limits:** Transkript-Cap, Waiting-Limit, Budget-Klemme, Ausgabegröße je Worker (ca. 2000 Tokens).
- **Pfade:** Root nur unterhalb des konfigurierten Roots; Name-Validierung gegen Traversal.

---

## 11. Testplan

**Unit**
- `memory.ts` Round-Trip: parse → serialize → parse, byte-stabil; unbekannte Zeilen bleiben.
- `paths.ts`: Name-Validierung, Traversal-Abwehr.
- `budget.ts`: Ranking-Reihenfolge (pin/open nie), Budget-Klemme, Grund-Strings.
- `recall.ts`: Folding (`ü/ue`, Datum, Zahl), IDF-Gewichtung, Cap.
- `redaction.ts`: Arten, keine False-Positives auf normalem Text.

**Integration** (Fake-Generate injizieren)
- `remember` → Proposal → `apply` → Waiting Conversation + Event.
- `memorize` → Notes + Budget-Archiv → `apply`.
- `review` → Pins nur umformuliert, kein Textwachstum, nichts gelöscht.
- Staleness: Memory zwischen Proposal und Apply ändern → Apply verweigert.
- Waiting-Limit: 20 → remember verweigert.

**Plugin-Smoke** (OpenCode)
- `/expert new billing` → Dateien vorhanden.
- `@billing Frage` → `expert_consult` aufgerufen, Antwort im Tool-Result, Memory unverändert.
- `/expert list` zeigt Füllstand.
- Skill `experts` geladen; `expert_list` liefert Katalog.

**GUI** (Phase 2)
- Component-Tests für Liste/Formular; manueller Desktop-Durchlauf CRUD + Apply.

---

## 12. Meilensteine

| M | Inhalt | Ergebnis |
|---|---|---|
| **M1** | Storage, Registry, Commands `new/list/show/edit/remove`, leeres Memory | Experten anlegbar/verwaltbar |
| **M2** | Tools + Prompt-Hook + Skill + Consult + Recall | `@name` funktioniert, read-only |
| **M3** | Proposals + remember/memorize/review + Budget/Ranking/Archiv | Lernen mit Gate |
| **M4** | Hint, History/Undo, Redaction-Härtung, Docs | Reife |
| **M5** | RPC + Settings-Page + Side-Panel | GUI (Desktop) |

Cut-line: M1–M3 = nutzbares Produkt; M4/M5 additiv.

---

## 14. Umsetzungsstand

**M1 — erledigt (2026-12-11).** Code unter `plugins/experts/`:

- `src/storage/`: `paths.ts` (Name/Root), `atomic.ts` (temp+rename, mkdir-Lock), `expert.ts` (Frontmatter),
  `memory.ts` (Sektionen, Zähler, Token-Schätzung).
- `src/domain/registry.ts`: `list/get/create/update/remove` (remove → `<root>/.trash/`).
- `src/integration/commands.ts`: `/expert list|show|new|edit|remove|help`.
- `npm run typecheck` und `npm run smoke` grün; End-to-End über `session.command` gegen 2.2.5 geprüft.

**Abweichung bei der Command-Ausgabe:** Ergebnis geht als `session.synthetic` mit
Markierungs-Direktive in die Session (`resume: true`). Das kostet eine billige Modellrunde, ist
aber sichtbar und deterministisch; `resume: false` würde nur in der Inbox liegen. Ein GUI-Panel
(M5, RPC) zeigt Ergebnisse später ohne Modellrunde.

**M2 — erledigt (2026-12-11).** Code unter `plugins/experts/src/`:

- `domain/recall.ts`: wortbasierte, read-only Suche (Folding `ü↔ue`, Datum/Zahl-Normalisierung,
  Wortstämme ab 5 Zeichen, IDF-Gewichtung, Cap 10/25, Quellen `note|conversation|chronos|archive`).
- `domain/consult.ts`: `consultExpert` mit Modell-Reihenfolge `EXPERT.md` → `defaultModel` →
  Session-Modell → Host-Default; read-only, `signal`-Checks, `formatModelRef`/`parseModelRef`.
- `prompts/consult.ts`: Memory-Auszug (budgetiert, Reihenfolge Notes → Open → Chronos → Waiting)
  + Recall-Fundstellen + Regeln (Sprache der Frage, nichts erfinden, read-only).
- `integration/tools.ts`: Namespace `expert` via `options.namespace`, `expert_list`/`expert_consult`/
  `expert_recall` mit JSON-Schema-Inputs; Session-Modell aus `session.get`.
- `integration/prompt-hook.ts`: `@name` → `expert:<name>` + `event.metadata.experts`; unbekannte
  Namen unverändert.
- `integration/skill.ts`: Skill `experts` (Katalog nicht eingebettet), `ctx.skill.reload()` nach CRUD.
- `index.ts` registriert Skill, Commands, Tools, Prompt-Hook.

`npm run typecheck` und `npm run smoke` grün; Tools live in Desktop 2.2.5 geprüft
(`tools.expert.list/consult/recall`; `expert_list` als effektiver Name).

**Nächster Schritt:** M3 — Proposals (`.pending/`) + `remember`/`memorize`/`review` + Budget/Ranking
+ Archiv-Begründungen, Freigabe über `/expert apply|reject|proposals`.

**M3 — erledigt (2026-12-12).** Code unter `plugins/experts/src/`:

- `redaction.ts`: Private Keys, AWS/GitHub/OpenAI/Slack-Tokens, JWT, Bearer, `NAME=secret`-Zeilen
  → `[REDACTED:<art>]`; `redactSecrets(text, enabled)`.
- `storage/events.ts`: `appendEvent` mit SHA-256-Kette (`sha=` pro Zeile), `fingerprint()`.
- `storage/proposals.ts`: `.pending/<id>.json` (`ProposalRecord`: action, summary, baseFingerprint,
  kompletter memory-Text, archiveAppend, depth); `write/read/find/list/delete`.
- `storage/archive.ts`: `archiveBlock(reason, content)` (`## <date> — <reason>`), `appendArchive`.
- `storage/memory.ts`+: `parseNotes/renderNotes`, `serializeMemory/setSection/getSection`,
  `addWaitingConversation/addChronosEntry/parseWaiting/setSection`.
- `domain/budget.ts`: `worth(note)` = kind + use(min 7) + recency − size, Pins geschützt,
  `applyBudget(memory, budget)` archiviert aufsteigend nach Worth mit Grund-String
  `nicht berührt seit <datum>, <n>-mal abgerufen`.
- `domain/lifecycle/ops.ts`: `applyOps` (add/update/supersede/close/drop) auf Arbeitskopie;
  kein Löschen, `update` weigert sich bei Textwachstum.
- `domain/lifecycle/{shared,remember,memorize,review}.ts`: Proposal-Flow mit Staleness-Prüfung
  (`baseFingerprint`), Waiting-Limit-Bruch, Transcript-Cap, Budget-Clamp.
- `prompts/worker.ts`: Worker-Prompts + `parseOps`/`parseRemember` mit Warnungen statt Fehler.
- `integration/transcript.ts`: `session.context` → gekappte USER/ASSISTENT-Zeilen
  (Tool-/Synthetic-/System-Teile raus).
- `integration/commands.ts`: `remember|memorize|review|proposals|apply|reject` dazu.

`npm run typecheck`, `npm run smoke` (Domain + Lifecycle) und `npm run smoke:commands`
(Command-Wiring mit Stub-Context) grün.

**M4 — erledigt (2026-12-12).** Code unter `plugins/experts/src/`:

- `redaction.ts`: 11 Regeln mit per-Regel-`build`-Callback (Zuweisungs-Regeln behalten
  Schlüssel und Trenner wörtlich bei, rotieren nur den Wert); `generate.ts`
  (`redactedGenerate`/`redactionNote`) ist der zentrale Guard — beide Call-Sites laufen
  darüber, ein Bypass ist nicht möglich. Die Anzahl geht nur in Command-Ausgabe/Tool-Metadaten,
  nie der Inhalt.
- `integration/hint.ts`: `createHintController` zählt User-Nachrichten pro Session im
  Plugin-Storage (`experts.hint.<sessionID>`, Threshold `hintAfter`, Clamp 0–100) und setzt den
  Hinweis als Instructions-Entry `experts.hint` (`session.instructions.entry.put/remove`);
  Storage-/Instructions-Fehler werden geschluckt. `hint.onClean` (nach `remember`) entfernt ihn.
- `storage/history.ts`: `takeSnapshot` (MAX 20, älteste werden beim Schreiben verworfen),
  `snapshotSummary`; `undo` verifiziert `fingerprint(memory) === meta.after`, sonst
  `ExpertError("stale")` — neuere Hand-Edits werden nie still verworfen. Der Snapshot wird bei
  Erfolg verbraucht.
- `/expert history|undo` Command.

`npm run typecheck`, `npm run smoke` und `npm run smoke:commands` grün.

**M5 — erledigt (2026-12-12).** RPC + GUI:

- `src/rpc.ts`: PURE geteilter Vertrag — 12 Methoden (`list`/`get`/`create`/`update`/`remove`/
  `remember`/`memorize`/`review`/`proposals`/`apply`/`reject`/`consult`), 2 Events (`changed`,
  `proposals`), DTOs + JSON-Schemas; `EventObjectSchema` (Index-Signatur) für Event-Schemas, da der
  Host das Literal `type: "object"` verlangt.
- `src/integration/rpc.ts`: `createRpcHandlers(ctx, options, emit)`-Fabrik; Handler akzeptieren
  `unknown` und casten intern zu DTOs. Alle `consult`/`remember`/`memorize` laufen durch
  `redactedGenerate`.
- `src/index.ts`: registriert via `ctx.rpc.register(Experts, handlers)`; Dispose über
  `registration.dispose()`.
- `src/gui.tsx`: Solid-GUI — Settings-Page (id `experts`) + Side-Panel (region `side`);
  englische Beschriftungen; nur Host-Primitives (`ctx.ui.Markdown`, `ctx.dialogs.confirm`,
  `ctx.toast.show`); Invalidierung über `events.on("changed"/"proposals")`.
- Build: `package.json`-Exports `./rpc` + `./gui-experimental`; `vite.config.ts` (`gui()`-Preset);
  Dev-Deps `solid-js`, `vite` (≥6, Peer von `@opencode/plugin`), `vite-plugin-solid`.

`npm run typecheck`, `npm run build` (→ `dist/gui-experimental.cjs`), `npm run smoke` und
`npm run smoke:commands` grün. Alle Meilensteine M1–M5 sind gebaut.

---

## 13. Offene Punkte (beim Bau klären, keine Blocker)

1. Argument-Format von `prompt.text` bei `/expert new billing Hallo` — empirisch testen.
2. Exakte `session.context`-Nachrichtenform (Rollen, Tool-Teile) für Transkript-Cap.
3. `experimental.idle`-Payload für den Lern-Hinweis.
4. Ob globale `plugins`-Einträge in Desktop 2.2.5 einen App-Neustart brauchen.
5. Default-Modell von `experimental.generate.text` ohne `model` (wir setzen es explizit).
6. `ctx.skill.transform` + `reload()` nach CRUD (geplant: ja).
7. GUI: `./gui-experimental` als vorab gebautes CJS-Bundle (`@opencode/plugin/gui/vite`), Phase 2.
