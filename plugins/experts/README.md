# Experts — OpenCode plugin (M5)

Persistente, konsultierbare Experten mit Memory. Ziel-Runtime: OpenCode Desktop **2.2.5**.

Vollständige Benutzerdoku: [docs/BENUTZERDOKU.md](../../docs/BENUTZERDOKU.md).

Schnellstart:

```bash
/expert new billing Billing
/expert list
```

Dann im Composer: `@billing Wie läuft das Mahnwesen?` — oder die Agent-Tools
`expert_list`, `expert_consult`, `expert_recall` nutzen.

## Installieren

`~/.config/opencode/opencode.json` (oder Projekt-`opencode.json`):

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

Alternativ das Verzeichnis unter `<projekt>/.opencode/plugins/experts/` ablegen (lädt automatisch).

Nach Änderungen an `plugins` die App bzw. den Server neu starten.

## Befehle

```
/expert list                 Alle Experten mit Füllstand
/expert show <name>          Definition, Memory-Zähler, Chronos
/expert new <name> [title]    Neuen Experten anlegen
/expert edit <name>          Pfad der EXPERT.md anzeigen
/expert remove <name>        In den Papierkorb verschieben (<root>/.trash/)

/expert remember [@name] [Hinweis]              Session als Waiting Conversation vorschlagen
/expert memorize <name>                       Waiting Conversations zu Notes verdichten
/expert review <name> [wording|wording+archive]  Notes glättet
/expert proposals [name]    Offene Vorschläge anzeigen
/expert apply <id>          Vorschlag schreiben (atomar, mit Fingerprint-Prüfung)
/expert reject <id>         Vorschlag verwerfen
/expert history <name>      Snapshots eines Experten anzeigen
/expert undo <name> [id]   Letzten (oder benannten) Schreibzug zurückrollen
/expert help
```

Lernen ist immer zweistufig: **Vorschlag → Freigabe → Schreiben**. Vorschläge liegen als JSON unter
`<root>/<name>/.pending/`; `apply` schreibt nur, wenn sich `memory.md` seit dem Vorschlag nicht
geändert hat (Staleness-Schutz). Nie wird still gespeichert, nie gelöscht (Archiv statt Delete).

Commands werden über den Composer (Desktop/TUI) dispatcht. `opencode run "/expert …"` führt sie **nicht** aus.

## Konsultieren

- **`@name` im Prompt** (z. B. `@billing Frage`): der Prompt-Hook ersetzt bekannte Namen durch
  `expert:<name>` und setzt `event.metadata.experts`; der Agent ruft `expert_consult`.
  Unbekannte Namen bleiben unverändert (`@file`-Semantik).
- **Tools** (Namespace `expert`): `expert_list`, `expert_consult({name, question})`,
  `expert_recall({name, query, scopes?, limit?})`.
- **Skill `experts`**: beschreibt den Workflow list → consult; Katalog wird zur Laufzeit
  über `expert_list` geholt, nicht eingebettet.

Consult läuft als isolierter `ctx.experimental.generate.text`-Call mit Experten-Instructions +
Memory-Auszug + Recall-Fundstellen. Modell-Reihenfolge: `EXPERT.md` → `defaultModel` →
Session-Modell → Host-Default. Read-only; nichts wird gespeichert.

## Ablage

```
<root>/<name>/
├── EXPERT.md        # Frontmatter + Instructions
├── memory.md        # Chronos · Notes · Open items · Waiting conversations
├── archive.md
├── events.md
└── .pending/        # Vorschläge (Freigabe-Gate)
```

Default-Root: `~/.local/share/opencode/experts`.

## GUI (OpenCode Desktop)

Zwei Oberflächen, ein RPC-Vertrag (`experts`, 12 Methoden, 2 Events):

- **Settings-Seite** (`experts`): Experten anlegen/bearbeiten/löschen (mit
  Bestätigung), Memory- und Archiv-Überblick, Proposals mit Apply/Reject.
- **Side-Panel** (region `side`): Expertenliste, Recall-Suche über Memory/Archiv,
  Consult-Eingabe — Antwort read-only als Markdown.

Beschriftungen englisch. Das Bundle baut aus `src/gui.tsx` über das `gui()`-Vite-Preset
(`npm run build` → `dist/gui-experimental.cjs`, Export `./gui-experimental`).

## Entwicklung

```bash
cd plugins/experts
npm install
npm run typecheck
npm run build
npm run smoke
npm run smoke:commands
```

`smoke` prüft Domäne/Recall/Prompt-Hook/Consult mit Fake-Generate; `smoke:commands` das
Command-Wiring (inkl. Lifecycle) mit Stub-Context.

## Stand

**M5 — erledigt:** RPC-Vertrag (`src/rpc.ts`, 12 Methoden, 2 Events), Server-Handler
(`src/integration/rpc.ts`), Solid-GUI (`src/gui.tsx`: Settings-Page + Side-Panel, englische
Beschriftungen, nur Host-Primitives), Vite-Build (`npm run build` →
`dist/gui-experimental.cjs`). `npm run typecheck` + `npm run build` + `npm run smoke` +
`npm run smoke:commands` grün.

**M4 — erledigt:** Lern-Hinweis (`integration/hint.ts`, Threshold `hintAfter`, Zähler im
Plugin-Storage, Entfernen bei „remember"/neuer Session), History/Undo (`storage/history.ts`,
`.history/`-Snapshots mit Fingerprint-Prüfung, `/expert history|undo`), Redaction-Härtung
(`redaction.ts` mit 11 Regeln inkl. Token-Rules, zentraler `generate.ts`-Guard
`redactedGenerate`), Docs. `npm run typecheck` + `npm run smoke` +
`npm run smoke:commands` grün.

**M3 — erledigt:** Lifecycle `remember`/`memorize`/`review` mit Vorschlags-Gate
(`.pending/<id>.json`, `baseFingerprint`-Staleness-Prüfung), `/expert proposals|apply|reject`,
Secret-Redaction, SHA-256-Event-Kette, Archiv mit Begründungen, Budget/Ranking
(`domain/budget.ts`), Transcript-Cap. `npm run typecheck` + `npm run smoke` +
`npm run smoke:commands` grün.

**M2 — erledigt:** Tools (`expert_list`/`expert_consult`/`expert_recall`), Prompt-Hook `@name`,
Skill `experts`, Recall (Folding/IDF/Datum/Zahl), Consult über `ctx.experimental.generate.text`.
`npm run typecheck` + `npm run smoke` grün; Tools live in Desktop 2.2.5 geprüft
(`tools.expert.*`, `expert_list` als effektiver Name).

**M1 — erledigt:** Storage, Registry, Commands `new/list/show/edit/remove`.
