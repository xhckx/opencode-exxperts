# Verify-Ergebnisse (Basis für M1–M5)

Stand 2026-12-12 · geprüft gegen die **tatsächlich genutzte Runtime** und die dazu passenden Pakete.

## 1. Runtime

| Fakt | Wert |
|---|---|
| App | `/Applications/OpenCode.app` — **OpenCode Desktop 2.2.5** |
| Gebündelte CLI | `/Applications/OpenCode.app/Contents/Resources/opencode-cli` → `opencode v2.2.5` |
| Plugin-SDK | `@opencode/plugin@2.2.5` (Typen aus dem npm-Tarball geprüft) |
| Schema | `@opencode/schema@2.2.5` |
| Client/Protocol | `@opencode/client@2.2.5`, `@opencode/protocol@2.2.5` |
| Effect | `effect@4.1.0` — als `peerDependency ^4.0.0`, nie gebündelt |
| Irrelevant | `/opt/homebrew/bin/opencode` = `1.18.30` (alte V1-CLI, nicht die Runtime) |

Alle Aussagen unten stammen aus den 2.2.5-`d.ts`, nicht aus der aktuellen Online-Doku (die zeigt 2.5.1).

## 2. Plugin-Vertrag (2.2.5)

```ts
export default Plugin.define({
  id: "experts",
  async setup(ctx) { /* … */ },
})
```

- `Plugin.define` gibt `{ id, setup }` zurück; der Loader akzeptiert nur `{ id, effect|setup }`.
- `setup` darf eine Cleanup-Funktion zurückgeben.
- `ctx.options` = Objekt aus `plugins: [{ package, options }]`.

### Laden

- Projektlokal: Verzeichnis unter `.opencode/plugins/` lädt automatisch.
- Global: `plugins` in `opencode.json(c)`; Einträge dürfen **absolute Pfade**, relative Pfade und `file://` sein.
- Lokales Verzeichnis mit `package.json` (`name` + `exports`) löst Parts über die Exports auf.
- Ohne `name`/`exports`: Dateinamen `server` (sonst `index`), `tui`, `rpc` mit `.ts`/`.tsx`/`.js`; GUI nur `gui-experimental.cjs|js`.
- Absolute Datei als Target lädt genau diese Datei als Server-Part.

### Context (2.2.5)

`app`, `location`, `options`, `agent`, `aisdk`, `command`, `credential`, `event`,
`experimental` (`terminal`, `generate`, `artifact`), `integration`, `mcp`, `model`,
`generate` (deprecated), `permission`, `plugin`, `provider`, `reference`, `rpc`,
`session`, `shell`, `skill`, `storage`, `tool`, `vcs`, `websearch`, `worktree`.

### Generieren

```ts
await ctx.experimental.generate.text({
  model: { providerID: "anthropic", id: "claude-sonnet-5-5" }, // optional
  prompt: "…",
}) // → { text: string }
```

Kein Session-Kontext, keine Tools, keine History. Es gibt **keinen** separaten System-Prompt-Parameter.

### Session

`SessionDomain` = `list, create, get, remove, switchAgent, switchModel, prompt, generate,
command, compact, synthetic, interrupt, update, move, context` + `wait, instructions` + `hook`.

- **Kein `session.form`** (das kam erst nach 2.2.5).
- `session.generate({ sessionID, prompt })` existiert und nutzt das Session-Modell (Alternative zu `experimental.generate`).
- `session.synthetic({ sessionID, text, description?, metadata? })` für Systemnotizen.
- `session.context({ sessionID })` liefert die Nachrichtenliste.
- `session.instructions.entry.put/remove` für keyed Context-Blöcke.

### Hooks

`SessionHooks`: `prompt`, `context`, `compaction`, `generate`, `title`,
`model.request`, `http.request/response`, `experimental.ws.*`, `retry`, `experimental.idle`.

`prompt` ist mutierbar (`event.prompt.text`, `.files`, `.metadata`, `.delivery`).

### Tools

```ts
await ctx.tool.transform((editor) => {
  editor.add({
    name: "consult",
    description: "…",
    input: { type: "object", properties: { name: { type: "string" }, question: { type: "string" } } },
    options: { namespace: "expert" },
    execute: async (input, context) => ({ content: "…" }),
  })
})
```

- Promise-Tools: `execute` → `Promise<Tool.Result>`; `context.signal` vorhanden.
- Input: Effect-Schema, Standard-Schema oder JSON-Schema.
- **Namespace:** wirkt nur über `options.namespace` je Tool → `expert_consult`.
  `editor.namespace(…)` hat auf die Namen keinen sichtbaren Effekt (siehe Abschnitt 5).

### Commands

```ts
await ctx.command.transform((editor) => {
  editor.add({
    name: "expert",
    description: "…",
    execute: async ({ sessionID, prompt, delivery }) => { /* … */ },
  })
})
```

Echte Runtime-Commands (kein Markdown). `execute` bekommt `prompt.text` und `delivery`;
Antworten an die Session über `session.synthetic` / `session.prompt`.

### Skills

`editor.add({ id, name, description?, autoinvoke?, path, content })`; `ctx.skill.reload()` nach Änderungen.

### RPC

`Rpc.define({ id, methods, events })`, `ctx.rpc.register(definition, handlers)` → `{ events.emit, dispose }`.
Schemas: Effect-Schema, Standard-Schema oder JSON-Schema.

### Storage & Event

- `ctx.storage` ist ein JSON-Key-Value-Store (`get/set/remove/scan`) — **kein Dateisystem**.
  Experten-Verzeichnisse werden daher direkt mit Node `fs` unter dem konfigurierten Root verwaltet.
- `ctx.event.subscribe({ types?, signal? })` als AsyncIterable; `ctx.location` liefert `directory`, `workspaceID`, `project`.

## 3. Delta zu 2.5.1 (Online-Doku) — relevant für uns

| Bereich | 2.5.1 | 2.2.5 |
|---|---|---|
| `session.form` | vorhanden (`string`, `number`, `integer`, `boolean`, `multiselect`, `external`) | **fehlt** |
| Approval per Form | möglich | **nicht möglich** |
| API für Generate | `experimental.generate.text` | gleich |

**Konsequenz:** Der Lifecycle bleibt bei **Datei-Proposal + `/expert apply <id>`**.
Formulare sind frühestens nach einem Desktop-Upgrade eine Option, kein M1-Bestandteil.

## 4. Command-Verhalten (empirisch geprüft)

- `session.command({sessionID, name:"expert", text:"list"})` führt den Plugin-Command aus.
  `prompt.text` enthält **nur** den Text nach dem Command-Namen (`"list"`), nicht `/expert list`.
- `opencode run "/expert list"` führt **keinen** Plugin-Command aus — der Text geht als normaler
  Prompt an das Modell. Commands werden nur über den Composer/`session.command` dispatcht.
- `session.synthetic({…})` mit `resume: true` (Default) startet einen Modellschritt. Ohne klare
  Anweisung ruft das Modell dann eigene Tools auf. Mit der Direktive „bereits ausgeführt, keine
  Tools, nur den Block ausgeben" hält es sich daran.
- `session.synthetic({…, resume: false})` legt die Nachricht nur in die Inbox (`session.inbox.list`),
  kein Modellschritt; sie wird erst beim nächsten Nutzer-Prompt zugestellt.
- `ctx.command.list()` liefert `{ location, data: [...] }`, kein Array.

M1 nutzt `resume: true` plus Markierungs-Direktive: eine billige Modellrunde, dafür sichtbar und
deterministisch in der Ausgabe. Ein späterer GUI-Panel-Weg (RPC) umgeht das Modell ganz.

## 5. Tools & Prompt-Hook (empirisch geprüft, M2)

- **Namespace:** `editor.namespace(…)` hat **keinen** Effekt auf den Tool-Namen. Der effektive
  Name entsteht aus `tool.options.namespace` (Host: `q(J) = J.options?.namespace === undefined ?
  J.name : \`${namespace.replaceAll(".","_")}_${J.name}\``). Mit `options: { namespace: "expert" }`
  heißen die Tools `expert_list`, `expert_consult`, `expert_recall`.
- **Code-Mode-Katalog:** namespaced Tools erscheinen als Gruppe `expert` mit Pfaden
  `tools.expert.list`, `tools.expert.consult`, `tools.expert.recall` (nicht `tools.list`).
- **Inputs:** JSON-Schema-Objekte funktionieren; kein `effect`-Import zur Laufzeit nötig.
- **Session-Modell:** `ctx.session.get({sessionID}).model` liefert im Promise-API-Adapter einen
  **plain** `ModelRef` (`id: string`), nicht den branded `Model.Ref`. Vor `generate.text` über
  `provider/id` re-parsen.
- **Generate-Fehler:** `ctx.experimental.generate.text` wirft bei Provider-Limits (z. B. „Free usage
  limit reached") einen Fehler; der Tool-`execute` kann ihn weiterreichen — die Session zeigt
  `Konsultation fehlgeschlagen: …`.
- **Prompt-Hook:** `ctx.session.hook("prompt", cb)` liefert mutierbare `event.prompt.text` und
  `event.metadata`. `@billing` → `expert:billing`; `mail@billing`, `@billing.md`, unbekannte Namen
  bleiben unverändert (Lookbehind/Lookahead über Prefix-Zeichen und `(?![a-z0-9._/-])`).
- **Skill:** `ctx.skill.transform` + `Skill.ID.make/Skill.Name.make` + `path` (branded `AbsolutePath`)
  funktioniert; `ctx.skill.reload()` danach. `autoinvoke: false` setzt den Skill nicht automatisch.
- **Laden:** Die Desktop-App lädt globale `plugins`-Einträge live (Tools erschienen im laufenden
  Code-Mode-Katalog, ohne App-Neustart). Ein Neustart bleibt trotzdem empfehlenswert.

## 6. Lifecycle & Lernen (empirisch geprüft, M3/M4)

- **`session.context({sessionID})` liefert eine Nachrichtenliste** mit `type`-Feld je
  nachricht: User-Nachrichten tragen den Text in `.text` (plain string), Assistant-Nachrichten in
  `.content[]` (Parts mit `type: "text"`). System-/Synthetic-Noise hat eigene `type`-Werte.
  `integration/transcript.ts` flacht das auf `NUTZER:`/`ASSISTENT:`-Zeilen (Cap 2.000 Zeichen je
  Nachricht, globales Budget 12.000 Zeichen).
- **`session.get({sessionID}).model`** ist im Promise-API-Adapter ein **plain** `ModelRef`
  (branded Typen greifen nur in den Typen, nicht zur Laufzeit). Der Lifecycle re-parsed über
  `toModelRef` (Export aus `domain/consult.ts`), bevor er `generate.text` aufruft.
- **Kein `session.form`** in 2.2.5 → Genehmigung läuft über `.pending/<id>.json`
  (vollständiger proposed `memory.md`-Text, `archiveAppend`, `baseFingerprint`) +
  `/expert apply <id>`. `apply` verweigert bei abweichendem Fingerprint (**stale**).
- **Command-Stub-Test:** `integration/commands.ts` hängt nur an `ctx.command.transform` und
  `ctx.session` — ein Stub-Context (Temp-Root, Fake-Generate) reicht, um den kompletten
  Lifecycle-Pfad (`scripts/command-smoke.ts`, `npm run smoke:commands`) deterministisch zu testen.
- **Redaction** ist case-insensitive (`password=GEHEIM` → `[REDACTED:env-secret]`); die
  `env-secret`-Regel behält den Variablennamen-Prefix bei.
- **Redaction-Härtung (M4):** `src/redaction.ts` bündelt 11 Regeln mit per-Regel-`build`-Callback
  (Zuweisungs-Regeln behalten Schlüssel und Trenner wörtlich bei, rotieren nur den Wert);
  `src/generate.ts` (`redactedGenerate`/`redactionNote`) ist der zentrale Guard — beide
  Call-Sites (`integration/commands.ts`, `integration/tools.ts`) laufen darüber, ein Bypass ist
  nicht möglich. Die Anzahl geht nur in Command-Ausgabe/Tool-Metadaten (`redactions: …`), nie
  der Inhalt (kein Host-Logger in `@opencode/plugin`).
- **Hint (M4):** `integration/hint.ts` (`createHintController`) zählt User-Nachrichten pro
  Session im Plugin-Storage (`experts.hint.<sessionID>`, Default-Threshold `hintAfter: 6`,
  Clamp 0–100) und setzt den Hinweis als Instructions-Entry `experts.hint`
  (`session.instructions.entry.put/remove`). Storage-/Instructions-Fehler werden geschluckt —
  der Hinweis blockiert nie eine Session. `hint.onClean` (nach `remember`) entfernt ihn.
- **History/Undo (M4):** `storage/history.ts` (`takeSnapshot`, MAX 20, älteste werden beim
  Schreiben verworfen); `undo` verifiziert `fingerprint(memory) === meta.after`, sonst
  `ExpertError("stale")` — neuere Hand-Edits werden nie still verworfen. Der Snapshot wird bei
  Erfolg verbraucht; `apply` legt den Snapshot inside `applyProposal` vor dem ersten Byte
  Schreibzug an (unter `withLock`).

## 7. RPC + GUI (M5 — geprüft an den 2.2.5-Typen)

- **Setup ist sync-only:** `Setup` = `(ctx: SetupContext<D>) => Cleanup | void`. Asynkrones
  `setup` (Promise) wird vom Host abgelehnt; nur der Server-Einstieg (`MainSetup`) darf ein
  Promise zurückgeben. Asynkrones gehört in `createKeyed`/`createLatest`.
- **`Plugin.define`** nimmt im GUI-Pfad kein top-level `id`-Feld an — der Host vergibt es.
- **Host-Module bleiben extern:** das Bundle `require`t zur Laufzeit `solid-js/web`,
  `solid-js` und `@opencode/plugin/gui`. Ein `node -e require(...)` des CJS-Bundles schlägt auf
  dem `./gui`-Subpath fehl — by design, diese Module lösen nur in der App-Runtime auf.
- **Modulauflösung:** GUI-Imports müssen die Listen aus `pluginSharedModules`/
  `pluginWindowModules` treffen; `@opencode/client` liegt nested unter
  `@opencode/plugin/node_modules/` und ist von dort importierbar.
- **Typen sind lose:** beide Seiten (Handler und Client) sehen open-record-Schemas als
  `unknown` — `ctx.client.rpc(Experts)` ist per Cast auf das DTO-Interface zu tippen.
- **Event-Schemas** brauchen das Literal `type: "object"` (Index-Signatur im Schema-Objekt);
  Event-Namen dürfen nicht mit Methodennamen kollidieren.
- **Emit-Signatur:** `registration.events.emit("changed", { name })` — separate Argumente,
  kein Tupel. Registrierung via `ctx.rpc.register(Experts, handlers)`, Abbau über
  `registration.dispose()`.
- **GUI-Host-Verträge:** `PanelTab`-Objekte werden gecacht; Panel-Key
  `${plugin}:${id}`; Regionen u. a. `side`; `OpenOptions.tab` akzeptiert
  `"open" | "preview" | "append" | "select"`.
- **Host-Primitives statt eigener Chrome:** `ctx.ui.Markdown`, `ctx.dialogs.confirm`,
  `ctx.toast.show`; routete Session-Objekte sind per Visit eingefroren — Getter zur
  Use-Zeit lesen, nie destructuren.
- **Build:** das `gui()`-Vite-Preset verlangt **vite ≥6** (`@opencode/plugin` deklariert
  `peerOptional`); vite 5 scheitert an der Peer-Auflösung. `vite-plugin-solid` +
  `solid-js ^1.9` als Dev-Deps, tsconfig mit `jsx: "react-jsx"` und
  `jsxImportSource: "solid-js"`.

Ein manueller Laufzeit-Check der GUI in der App (CRUD + Apply-Flow) steht noch aus; die
Typen- und Build-Seite ist vollständig verifiziert (typecheck, Bundle 15,8 kB, Smokes grün).

## 8. Offene Kleinigkeiten (beim Bau klären, keine Blocker)

1. Format von `prompt.text` bei `/expert new billing Hallo` — geklärt: nur Argumente (`"new billing Hallo"`).
2. `session.context`-Nachrichtenform für den Transkript-Cap — geklärt, siehe Abschnitt 6.
3. Ob globale `plugins`-Einträge in Desktop 2.2.5 ohne Neustart der App neu geladen werden.
4. Modell-Default von `experimental.generate.text` ohne `model` (wir setzen es explizit, wenn kein Experten-Modell gesetzt ist).
5. Ob der Desktop-Composer Plugin-Commands genauso dispatcht wie `session.command` (stark anzunehmen).

## 9. Ergebnis

Kein Runtime-Mismatch. Ziel ist **2.2.5**, nicht 2.5.1.
Das [SPEC](./SPEC.md) ist entsprechend korrigiert; M1–M5 sind gebaut, M3–M5 zusätzlich
per Command-Stub-Smoke bzw. Bundle-Build geprüft.
