# OpenCode Experten

Ein OpenCode-V2-Plugin, das das exxperts-Konzept ("Rooms" als persistente AI-Kollegen mit genehmigungsgesteuertem Memory) überträgt. Räume heißen hier **Experten**.

## Language

**Experte**:
Persistente Wissenseinheit mit eigener Identität und durablem, menschen-genehmigtem Memory, die in Sessions per Referenz konsultiert wird.
_Avoid_: Raum, Room, Agent, Chat

**Session**:
Ein OpenCode-Gespräch, in dem ein oder mehrere Experten referenziert werden. Die Session behält ihre eigene Identität und ihr Modell.
_Avoid_: Konversation, Thread, Room

**Consult**:
Read-only-Abfrage eines Experten aus einer Session heraus. Der Experte antwortet selbst; seine Antwort fließt als Tool-Result in den Kontext der Session.
_Avoid_: Delegation, Chat, Übergabe

**Memory**:
Durable, vom Menschen genehmigte Wissensdatei eines Experten. Wird nur über die Lifecycle-Workflows verändert, nie still.
_Avoid_: Kontext, Cache, History

**Waiting Conversation**:
Eine gespeicherte, aber noch nicht verdichtete Session-Zusammenfassung im Memory. Puffer zwischen `remember` und `memorize`.

## Storage

Ein globales Verzeichnis pro Experte unter `~/.local/share/opencode/experts/` (XDG-Datenverzeichnis, weil Memory wächst). Definition und Memory liegen zusammen:

```
~/.local/share/opencode/experts/<name>/
├── EXPERT.md      # Identität
├── memory.md      # Chronos · Notes · Open items · Waiting conversations
├── archive.md     # was Memory verlassen hat, mit Grund
└── events.md      # Schreib-Historie mit SHA-256-Fingerprints
```

`EXPERT.md` (YAML-Frontmatter + Body):

```yaml
---
title: Billing
name: billing
description: Kennt Rechnungsstellung, Zahlungsströme und Mahnwesen.
model: anthropic/claude-sonnet-5-5   # optional; sonst Session-Modell
created: 2026-12-11
---
Stehende Instructions des Experten (Freitext).
```

`memory.md` (vier feste Sektionen):

- **Chronos** — kompakte zeitliche Wirbelsäule der Experten-Historie.
- **Notes** — dauerhaftes Wissen, nach Topic gruppiert. Jede Note trägt id, Speicherdatum, Pin, Herkunfts-Session.
- **Open items** — offene Schleifen, die weitergetragen werden.
- **Waiting conversations** — gespeicherte, noch nicht verdichtete Zusammenfassungen (neueste zuletzt).

## Memory lifecycle

Explizit, nutzer-ausgelöst, nie still. Jeder Schritt: **Worker schlägt vor → Mensch genehmigt → System schreibt**.

- **remember** — Session → Vorschlag einer Zusammenfassung → Genehmigung → Waiting Conversation. Warnt, wenn der Puffer sich dem Limit (20) nähert.
- **memorize** — Waiting Conversations chronologisch → Notes (add/update/supersede, offene Punkte schließen, oder ziehen lassen) → Genehmigung.
- **review** — Notes verdichten/aufräumen, Erledigtes ins Archiv → Genehmigung.

**Memory-Budget** (volles exxperts-Modell): Default 20.000 Tokens, einstellbar 10.000–80.000, gemessen an Notes + Open items. Bei Überschreitung wandern die am wenigsten wertvollen Notes ins Archiv, mit Begründung; Pins und Open items wandern nie. Rang folgt vier Faktoren: Notiz-Art (Working-Style > Fakt > Event), Recall-Häufigkeit, Aktualität, Größe. Nichts wird gelöscht — das Archiv ist der einzige Ausgang, jede Zeile trägt ihren Grund.

**Recall:** Der Experte kann sein Memory, sein Archiv und seine gespeicherten Sessions read-only durchsuchen, wenn eine Frage nicht aus den Notes beantwortbar ist. Lesen schreibt nichts zurück.

## Consult

- **Trigger:** `@name` in der Eingabe (Prompt-Hook) + `consult_expert`-Tool, das der Agent auch selbst aufrufen darf, wenn ein Experte passt (Auto-Invoke).
- **Ausführung:** isolierter `generate`-Call mit Instructions + Memory + Frage des Experten. Read-only by construction. Die Session führt danach weiter; die Antwort kommt als Tool-Result zurück.
- **Modell:** Session-Modell, außer `EXPERT.md` setzt `model`.
- Mehrere Experten pro Session erlaubt. Memory-Load ist lazy (nur bei Referenz).

## Management

Phase 1 — Server-Teil (läuft in TUI **und** Desktop):

```
/expert new <name> [Titel]   # Scaffolding: Titel, Beschreibung, Instructions
/expert list            # alle Experten + Memory-Füllstand
/expert show <name>     # EXPERT.md + Memory-Überblick
/expert edit <name>     # öffnet EXPERT.md
/expert remove <name>   # Bestätigung; Memory → Archiv, nicht löschen
/expert remember [@name]
/expert memorize <name>
/expert review <name>
```

`EXPERT.md` bleibt plain Markdown und per Hand editierbar.

Phase 2 — GUI-Part (nur OpenCode Desktop, `@opencode/plugin/gui`), über denselben RPC-Vertrag:

- **Settings-Page** `Settings → Experten`: Liste, Anlegen, Bearbeiten, Löschen (CRUD).
- **Side-Panel**: Browse/Consult während einer Session.

GUI-API ist experimental und kann sich zwischen Releases ändern — bewusst akzeptiert.

## Nice-to-have

Die Session darf signalisieren, dass es Zeit zum Lernen wäre (analog exxperts' Context-Meter / „time to sort"). Niedrige Priorität, kein automatisches Speichern.

## Decisions

- **Consult statt Agent-Switch** (2026-12-11): Experten werden on-demand konsultiert, nicht als aktiver Agent übernommen. Grund: mehrere Experten pro Session, lazy Memory-Load, kein Modellwechsel. Optionaler Subagent-"Deep Dive" bleibt später möglich.
- **Ein globales Verzeichnis pro Experte** (2026-12-11): Definition und Memory zusammen unter einem globalen Root, kein Projekt-Scope. Grund: einfachstes Modell; Experten sind persönlich. Preis: nicht per Git teilbar — bewusst akzeptiert.
- **Expliziter Memory-Lifecycle** (2026-12-11): Lernen ist nutzer-ausgelöst, nie still. remember/memorize/review bleiben getrennt.
- **Consult = eigener Model-Call** (2026-12-11): Der Experte antwortet selbst (isolierter `generate`), read-only. Memory-Injektion bleibt späterer Kostentuner.
- **Volles Memory-Modell** (2026-12-11): Chronos · Notes · Open items · Waiting, plus Budget, Ranking-Verdrängung, Archiv-Begründungen, Recall-Zähler. Maximale Treue zu exxperts; höherer Aufwand akzeptiert.
- **Modellwahl** (2026-12-11): Worker und Consult nutzen das Session-Modell; `EXPERT.md` kann ein eigenes `model` überschreiben.
- **Verwaltung: Commands + CRUD-GUI** (2026-12-11): Commands primär; GUI additiv in Phase 2. Desktop-only, experimental.
- **GUI-Flächen: Settings + Panel** (2026-12-11): Settings-Page für CRUD, Side-Panel für Browse/Consult.
