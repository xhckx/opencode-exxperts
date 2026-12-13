# Experten — Benutzerdoku

Persistente, konsultierbare Experten mit Memory für OpenCode. Ziel-Runtime: **OpenCode Desktop 2.2.5**.
Plugin-Code: `plugins/experts/`.

---

## 1. Was sind Experten?

Ein Experte ist eine **schlafende Wissenseinheit**: eigene Definition (`EXPERT.md`) und eigenes,
dauerhaftes `memory.md`. Er wird nicht automatisch aktiv. Immer dann, wenn du oder der Agent eine
Frage an ihn richtet, wird er **read-only konsultiert**:

- Der Experte antwortet aus **seiner Definition und seinem Memory** (eigener Modell-Call).
- Die Session wird nicht verändert, nichts wird gespeichert.
- Mehrere Experten pro Session sind möglich.

Experten sind **kein** Agent. Sie wechseln nicht das Modell der Session, wechseln keine Tools und
verändern nichts am Projekt.

---

## 2. Installation

### 2.1 Plugin einrichten

In `~/.config/opencode/opencode.json` (global) oder `<projekt>/opencode.json`:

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

Alternativ das Plugin-Verzeichnis unter `<projekt>/.opencode/plugins/experts/` ablegen — dann lädt
es automatisch.

**Danach die App bzw. den Server neu starten.**

### 2.2 Optionen

| Option | Default | Bedeutung |
|---|---|---|
| `root` | `~/.local/share/opencode/experts` | Ablage der Experten. Globales Verzeichnis, pro Experte ein Ordner. |
| `memoryBudgetTokens` | `20000` | Token-Budget für den Memory-Auszug beim Konsultieren. |
| `waitingLimit` | `20` | Max. Anzahl Waiting Conversations. `remember` bricht mit Hinweis auf `memorize`, wenn erreicht. |
| `defaultModel` | `null` | Modell für Consult, wenn kein Experte und keine Session eines setzen. Format: `provider/model`. |
| `redactSecrets` | `true` | Secret-Redaction vor Modell-Aufrufen beim Lernen (`remember`/`memorize`/`review`). |
| `hintAfter` | `6` | User-Nachrichten seit dem letzten `remember`, ab denen der Lern-Hinweis erscheint. `0` deaktiviert ihn; geclampt auf 0–100. |

### 2.3 Prüfen

Im Composer `/expert list` ausführen. Ohne Experten:

```
Noch keine Experten. Lege einen an mit /expert new <name> [title].
```

Der Skill `experts` und die Tools `expert_list`, `expert_consult`, `expert_recall` erscheinen
nach dem Neustart in den Tool-Listen.

---

## 3. Experten anlegen

```
/expert new <name> [title]
```

Beispiele:

```
/expert new billing Billing
/expert new rechnungsstellung "Rechnungsstellung & Mahnwesen"
```

Ohne Titel übernimmt der Name als Titel. Der Name wird automatisch aus dem Titel abgeleitet, wenn er
weggelassen wird. Gültig: `a–z`, `0–9`, `-`, 2–41 Zeichen, Beginn alphanumerisch (z. B. `rechnungsstellung-mahnwesen`).

Danach:

```
/expert show billing        # Übersicht
/expert edit billing        # zeigt den Pfad der EXPERT.md (extern öffnen/editieren)
/expert list                # alle Experten mit Füllstand
/expert remove billing      # verschiebt nach <root>/.trash/<name>-<Zeitstempel>/
```

**Nichts wird gelöscht.** `remove` verschiebt nur in den Papierkorb.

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

- `description`: Kurztext, erscheint in `expert_list`.
- `instructions`: Anweisungen, die immer in die Consult-Prompt-Eingabe einfließen.
- `model`: optional, überschreibt Session-Modell und `defaultModel`. Format `provider/model`.

---

## 4. Konsultieren

### 4.1 Per `@name` im Prompt

Schreibe in den Composer z. B.:

```
@billing Wie lauft das Mahnwesen und wann wird eskaliert?
```

Der Prompt-Hook erkennt `@billing` nur, wenn `billing` ein existierender Experte ist, und ersetzt
den Text durch `expert:billing`. Der Agent erkennt den Verweis und ruft `expert_consult` auf.
Unbekannte Namen bleiben unverändert (weiterhin `@file`-Semantik).

**Hinweis:** `@billing` funktioniert nur, wenn ein Experte mit diesem Namen existiert. Prüfe mit
`/expert list`.

### 4.2 Per Tool

Der Agent kann auch selbst konsultieren:

- `expert_list` — Katalog aller Experten (Name, Titel, Beschreibung, Modell, Füllstand).
- `expert_consult({ name, question })` — fragt den Experten. Read-only.
- `expert_recall({ name, query, scopes?, limit? })` — sucht gezielt in Memory/Archiv.

`expert_list` zuerst, wenn der Name unklar ist. Rate keine Namen.

### 4.3 Modellwahl

Reihenfolge:

1. `model` in `EXPERT.md` des Experten
2. `defaultModel` in der Plugin-Option
3. Session-Modell
4. Host-Default

Ein ungültiges `model` in `EXPERT.md` (z. B. ohne `provider/`) führt zu einer Fehlermeldung in
der Tool-Ausgabe — bewusst kein stiller Fallback.

### 4.4 Was der Experte sieht

Beim Konsultieren bekommt der Experte nur:

- seine Definition + Instructions,
- einen **gekürzten** Memory-Auszug (Notes → Open items → Chronos → Waiting),
- die relevantesten Recall-Fundstellen,
- deine Frage.

Die Session, Dateien und Tools sind für ihn unsichtbar. Er antwortet in der Sprache der Frage,
nennt bei Bedarf Datum/Quelle und sagt ausdrücklich, wenn eine Information im Memory fehlt.
Er behauptet nie, etwas gespeichert zu haben.

---

## 5. Memory

`memory.md` hat vier feste Sektionen:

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

**Aktuell (M3):** Das Plugin schreibt `memory.md`/`archive.md` ausschließlich über das
Freigabe-Gate (siehe Abschnitt 6). Editierst du die Dateien von Hand, lies der Experte sie sofort
— ein laufender Vorschlag wird beim Apply dann als veraltet abgelehnt (Fingerprint-Prüfung).

Markierungen:

- `<!-- e: id=m-1 kind=practice uses=3 saved=2025-03-12 -->` — Note, lesbar für Recall.
  `kind`: `practice | fact | event | closed`; `pin=true` schützt vor Budget-Verdrängung.
- `### Überschrift` — Topic bzw. Waiting Conversation.
- `## Chronos` — Zeilen mit `- ` (Datum am Anfang bevorzugt).

`archive.md` ist die Ausgangsliste: was das Memory verlassen hat, jeweils mit Datum und Grund
(`## 2026-03-12 — nicht berührt seit 2020-01-01, 0-mal abgerufen`). Nichts wird je gelöscht.

---

## 6. Lernen (Vorschlag → Freigabe → Schreiben)

Lernen ist **immer zweistufig**: ein Worker-Call erzeugt einen Vorschlag, du gibst ihn frei, das
System schreibt. Nie wird still gespeichert.

### 6.1 Die Befehle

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

**`remember`** fasst die aktuelle Session zusammen (Transkript, per Modell, gekürzt und mit
`redactSecrets` redigiert) und schlägt eine neue Waiting Conversation + Chronos-Eintrag vor.
Optionaler `[Hinweis]` steuert den Worker (z. B. `/expert remember @billing nur die
Mahnregeln`). Erreicht `waitingLimit`, bricht `remember` mit dem Hinweis, zuerst `memorize`
auszuführen.

**`memorize`** verdichtet bis zu 10 Waiting Conversations zu Notes (`add`/`update`/`supersede`/
`close`/`drop`-Ops), klammert dabei auf das `memoryBudgetTokens`-Budget (least-worthwhile-Notes
wandern mit Begründung ins Archiv, `pin=true` bleibt) und leert die verarbeiteten Conversations.
Überzahlige Conversations bleiben offen.

**`review`** glättet bestehende Notes: umformulieren, nie verlängern, nie löschen. Tiefe
`wording` (Default) erlaubt nur Updates/Schließen; `wording+archive` zusätzlich `drop` mit Grund.

### 6.2 Freigabe

Jeder Befehl endet mit einer Proposal-ID, z. B.:

```
Vorschlag remember-billing-2026-12-12T10-00-00-a1b2c3 erstellt (remember für billing).
Nichts gespeichert. Prüfen mit /expert proposals, dann:
  /expert apply remember-billing-2026-12-12T10-00-00-a1b2c3   schreibt die Änderungen
  /expert reject remember-billing-2026-12-12T10-00-00-a1b2c3  verwirft den Vorschlag
```

- `apply` prüft zuerst, ob sich `memory.md` seit dem Vorschlag geändert hat (z. B. von Hand
  editiert). Wenn ja: **stale** — neuen Vorschlag erzeugen, der alte verfällt.
- `apply` schreibt atomar: `memory.md`, ggf. `archive.md`, Eintrag in `events.md`
  (SHA-256-Kette), danach wird das Proposal entfernt.
- `reject` entfernt nur das Proposal. Es wird nichts geschrieben.
- `proposals` zeigt alle offenen Vorschläge mit ID, Aktion, Experte und Zusammenfassung.

Vorschläge liegen als JSON unter `<root>/<name>/.pending/` und sind menschlich lesbar/editierbar
(die `memory`-Datei darin ist der vollständige neue Stand).

### 6.3 Was nie passiert

- Kein stilles Schreiben — jede Änderung braucht `apply`.
- Kein Löschen — `drop`/`close`/Budget wandern immer mit Grund ins `archive.md`.
- Pins (`pin=true`) werden nie vom Budget archiviert.
- `update`-Ops dürfen Text nicht verlängern (Verdrängungsschutz); wachsende Vorschläge werden
  als Warnung übernommen, nicht geschrieben.

### 6.4 Lern-Hinweis

Nach einer Weile ohne `remember` erinnert dich das Plugin: Hat eine Session mehr als
`hintAfter` User-Nachrichten seit dem letzten Mal hinterlassen, hängt der nächste Prompt einen
nicht-persistierten Hinweis an (`session.instructions.entry.put({ key: "experts.hint", … })`).
Der Zähler liegt pro Session im Plugin-Storage (`experts.hint.<sessionID>`).

- `remember` (und eine neue Session) räumt den Hinweis wieder ab
  (`session.instructions.entry.remove`).
- Schlägt Storage oder Instructions fehl, verschluckt das Plugin den Fehler — der Hinweis
  blockiert nie eine Session.

### 6.5 History und Undo

Jeder Apply schreibt vorher einen Snapshot von `memory.md` nach
`<root>/<name>/.history/<id>.md` (+ `index.json`, max. 20 Snapshots, ältere werden beim
Schreiben verworfen).

```
/expert history <name>            Snapshots auflisten (ID, Aktion, Datum)
/expert undo <name> [snapshotId]  letzten oder benannten Snapshot wiederherstellen
```

- `undo` prüft zuerst, ob das live Memory noch zum `after`-Fingerprint des Snapshots passt.
  Haben sich seit dem Schreibzug neue Änderungen eingeschlichen (z. B. Hand-Edit), verweigert
  das Plugin mit Hinweis — es verwirft nie still neuere Änderungen.
- Ein erfolgreiches `undo` stellt den Zustand vor dem Schreibzug wieder her, meldet
  „zurückgesetzt" und verbraucht den Snapshot.

---

## 7. Recall

`expert_recall` ist wortbasiert, read-only und normalisiert:

- Umlaute/Diakritika (`ü↔ue`, `ä↔ae`, `ö↔oe`, `ß↔ss`)
- Datumsformen (`12.03.2025`, `2025-03-12`, `März 2025`)
- Zahlen (`55.000`, `55,000`, `55k` → `55000`)
- Wortstämme ab 5 Zeichen; seltene Terme wiegen mehr (IDF), Treffer limitiert (Default 10, max. 25)

`scopes` begrenzt die Suche: `notes`, `open`, `waiting`, `chronos`, `archive` (Default: alle).

Ausgabeformat:

```
1 von 1 Treffer(n) für "Mahnung" bei smoke-live:
  2025-03-12 · Note [m-1] · Mahnwesen — - Mahnungen laufen über SAP; Eskalation nach 30 Tagen.
```

`expert_recall` ist bewusst read-only: Es erhöht **keine** `uses`-Zähler. Die `uses`-Werte in den
Markierungen bleiben, wie sie sind, und fließen nur in die Budget-Ranking bei `memorize` ein.

---

## 8. GUI (OpenCode Desktop)

Neben den Befehlen und Tools bietet das Plugin zwei GUI-Oberflächen: eine
**Settings-Seite** und ein **Side-Panel**. Beide sprechen denselben RPC-Vertrag
an (12 Methoden, 2 Events); die Beschriftungen sind englisch.

### 8.1 Settings-Seite

Die Settings-Seite (id `experts`) verwaltet Experten, Memory und Vorschläge:

- **Experts** — Liste aller Experten mit Füllstand (notes, open items, waiting,
  chronos, tokens).
- **Formular** — Title, Name, Description, Instructions und Model (optional) zum
  Anlegen oder Bearbeiten.
- **Delete** — entfernt den Experten nach Bestätigung (wie `/expert remove`:
  Verschieben in den Papierkorb, kein endgültiges Löschen).
- **Memory overview** — `memory.md` und `archive.md` im Rohformat.
- **Proposals** — offene Vorschläge mit **Apply** / **Reject**.

### 8.2 Side-Panel

Das Side-Panel (region `side`) ist der read-only-Zugriff im laufenden Call:

- **Experts** — Liste; Klick wählt den Experten.
- **Recall** — durchsucht Memory und Archiv (wortbasiert, wie `expert_recall`).
- **Consult** — Frage eingeben; die Antwort wird read-only als Markdown
  gerendert.

### 8.3 Hinweise

- Die GUI ist additiv: ohne sie bleibt alles über die Befehle (§3–§7) und Tools
  (§4.2) nutzbar.
- Das Bundle wird aus `src/gui.tsx` über das `gui()`-Vite-Preset gebaut
  → `dist/gui-experimental.cjs` (Export `./gui-experimental`).

---

## 9. Grenzen und Troubleshooting

| Symptom | Ursache | Lösung |
|---|---|---|
| `/expert …` unbekannt | Plugin nicht geladen / App nicht neu gestartet | `plugins`-Eintrag prüfen, App neu starten |
| `@billing` bleibt im Prompt | Kein Experte mit diesem Namen | `/expert list`, ggf. `/expert new billing` |
| `@billing.md` nicht ersetzt | Sieht wie Datei aus (bewusst) | Datei-Referenz bleibt Datei-Referenz |
| `Konsultation fehlgeschlagen: Free usage limit…` | Modell-Limit des Providers | Abo oder eigenes Modell in `defaultModel`/`EXPERT.md` |
| `Modell "…" ist ungültig` | `model` ohne `provider/` | In `EXPERT.md` korrigieren |
| Tool `expert_*` fehlt | App nicht neu gestartet | App neu starten |
| Skill `experts` fehlt | `ctx.skill.reload()` fehlgeschlagen | App neu starten, `~/.local/share/opencode/experts` prüfen |
| Name ungültig | Sonderzeichen/Länge | Namen manuell angeben, z. B. `/expert new mein-experte` |

**Sicherheit/Privacy:** Experten liegen lokal unter `~/.local/share/opencode/experts/`. Consult-
Aufrufe senden Definition + Memory-Auszug an das gewählte Modell (gleiche Vertraulichkeit wie die
Session selbst). Kein automatisches Upload, kein Cloud-Speicher.

---

## 10. Entwickeln

```bash
cd plugins/experts
npm install
npm run typecheck
npm run smoke
npm run smoke:commands
```

- `npm run typecheck` — TypeScript, strict.
- `npm run smoke` — Domäne, Recall, Prompt-Hook, Consult mit Fake-Generate gegen Temp-Root.
- `npm run smoke:commands` — Command-Wiring (`/expert …` inkl. Lifecycle) mit Stub-Context.
- End-to-End in Desktop: App neu starten, `/expert new …`, `@name …`, `/expert list`,
  `/expert remember @name` → `/expert proposals` → `/expert apply <id>`.

Weitere Dokumentation: [README](../plugins/experts/README.md), [SPEC](./SPEC.md),
[VERIFY](./VERIFY.md), [CONTEXT](../CONTEXT.md), ADRs unter [docs/adr](./adr/).
