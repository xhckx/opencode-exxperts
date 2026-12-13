# Verification results (basis for M1–M5)

As of 2026-12-12 · verified against the **actually used runtime** and the matching packages.

## 1. Runtime

| Fact | Value |
|---|---|
| App | `/Applications/OpenCode.app` — **OpenCode Desktop 2.2.5** |
| Bundled CLI | `/Applications/OpenCode.app/Contents/Resources/opencode-cli` → `opencode v2.2.5` |
| Plugin SDK | `@opencode/plugin@2.2.5` (types verified from the npm tarball) |
| Schema | `@opencode/schema@2.2.5` |
| Client/Protocol | `@opencode/client@2.2.5`, `@opencode/protocol@2.2.5` |
| Effect | `effect@4.1.0` — as `peerDependency ^4.0.0`, never bundled |
| Irrelevant | `/opt/homebrew/bin/opencode` = `1.18.30` (old V1 CLI, not the runtime) |

All statements below come from the 2.2.5 `d.ts` files, not from the current online docs (which show 2.5.1).

## 2. Plugin contract (2.2.5)

```ts
export default Plugin.define({
  id: "experts",
  async setup(ctx) { /* … */ },
})
```

- `Plugin.define` returns `{ id, setup }`; the loader accepts only `{ id, effect|setup }`.
- `setup` may return a cleanup function.
- `ctx.options` = object from `plugins: [{ package, options }]`.

### Loading

- Project-local: a directory under `.opencode/plugins/` loads automatically.
- Global: `plugins` in `opencode.json(c)`; entries may be **absolute paths**, relative paths, and `file://`.
- Local directory with `package.json` (`name` + `exports`) resolves parts via the exports.
- Without `name`/`exports`: filenames `server` (otherwise `index`), `tui`, `rpc` with `.ts`/`.tsx`/`.js`; GUI only `gui-experimental.cjs|js`.
- An absolute file as target loads exactly that file as the server part.

### Context (2.2.5)

`app`, `location`, `options`, `agent`, `aisdk`, `command`, `credential`, `event`,
`experimental` (`terminal`, `generate`, `artifact`), `integration`, `mcp`, `model`,
`generate` (deprecated), `permission`, `plugin`, `provider`, `reference`, `rpc`,
`session`, `shell`, `skill`, `storage`, `tool`, `vcs`, `websearch`, `worktree`.

### Generating

```ts
await ctx.experimental.generate.text({
  model: { providerID: "anthropic", id: "claude-sonnet-5-5" }, // optional
  prompt: "…",
}) // → { text: string }
```

No session context, no tools, no history. There is **no** separate system prompt parameter.

### Session

`SessionDomain` = `list, create, get, remove, switchAgent, switchModel, prompt, generate,
command, compact, synthetic, interrupt, update, move, context` + `wait, instructions` + `hook`.

- **No `session.form`** (that only came after 2.2.5).
- `session.generate({ sessionID, prompt })` exists and uses the session model (alternative to `experimental.generate`).
- `session.synthetic({ sessionID, text, description?, metadata? })` for system notes.
- `session.context({ sessionID })` provides the message list.
- `session.instructions.entry.put/remove` for keyed context blocks.

### Hooks

`SessionHooks`: `prompt`, `context`, `compaction`, `generate`, `title`,
`model.request`, `http.request/response`, `experimental.ws.*`, `retry`, `experimental.idle`.

`prompt` is mutable (`event.prompt.text`, `.files`, `.metadata`, `.delivery`).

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

- Promise tools: `execute` → `Promise<Tool.Result>`; `context.signal` available.
- Input: Effect schema, standard schema, or JSON schema.
- **Namespace:** takes effect only via `options.namespace` per tool → `expert_consult`.
  `editor.namespace(…)` has no visible effect on the names (see section 5).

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

Real runtime commands (no Markdown). `execute` receives `prompt.text` and `delivery`;
answers go to the session via `session.synthetic` / `session.prompt`.

### Skills

`editor.add({ id, name, description?, autoinvoke?, path, content })`; `ctx.skill.reload()` after changes.

### RPC

`Rpc.define({ id, methods, events })`, `ctx.rpc.register(definition, handlers)` → `{ events.emit, dispose }`.
Schemas: Effect schema, standard schema, or JSON schema.

### Storage & Event

- `ctx.storage` is a JSON key-value store (`get/set/remove/scan`) — **not the file system**.
  Expert directories are therefore managed directly with Node `fs` under the configured root.
- `ctx.event.subscribe({ types?, signal? })` as an AsyncIterable; `ctx.location` provides `directory`, `workspaceID`, `project`.

## 3. Delta to 2.5.1 (online docs) — relevant for us

| Area | 2.5.1 | 2.2.5 |
|---|---|---|
| `session.form` | available (`string`, `number`, `integer`, `boolean`, `multiselect`, `external`) | **missing** |
| Approval via form | possible | **not possible** |
| API for generate | `experimental.generate.text` | same |

**Consequence:** the lifecycle stays with **file proposal + `/expert apply <id>`**.
Forms are an option at the earliest after a desktop upgrade, not an M1 component.

## 4. Command behavior (empirically verified)

- `session.command({sessionID, name:"expert", text:"list"})` executes the plugin command.
  `prompt.text` contains **only** the text after the command name (`"list"`), not `/expert list`.
- `opencode run "/expert list"` does **not** execute a plugin command — the text goes to the model as
  a normal prompt. Commands are dispatched only via the composer/`session.command`.
- `session.synthetic({…})` with `resume: true` (default) starts a model step. Without a clear
  directive, the model then calls its own tools. With the directive „already executed, no
  tools, only output the block", it sticks to it.
- `session.synthetic({…, resume: false})` only puts the message into the inbox (`session.inbox.list`),
  no model step; it is delivered at the next user prompt.
- `ctx.command.list()` returns `{ location, data: [...] }`, not an array.

M1 uses `resume: true` plus a marking directive: a cheap model round, but visible and
deterministic in the output. A later GUI panel route (RPC) bypasses the model entirely.

## 5. Tools & prompt hook (empirically verified, M2)

- **Namespace:** `editor.namespace(…)` has **no** effect on the tool name. The effective
  name comes from `tool.options.namespace` (host: `q(J) = J.options?.namespace === undefined ?
  J.name : \`${namespace.replaceAll(".","_")}_${J.name}\``). With `options: { namespace: "expert" }`
  the tools are named `expert_list`, `expert_consult`, `expert_recall`.
- **Code-mode catalog:** namespaced tools appear as the group `expert` with paths
  `tools.expert.list`, `tools.expert.consult`, `tools.expert.recall` (not `tools.list`).
- **Inputs:** JSON schema objects work; no `effect` import needed at runtime.
- **Session model:** `ctx.session.get({sessionID}).model` provides in the Promise API adapter a
  **plain** `ModelRef` (`id: string`), not the branded `Model.Ref`. Re-parse via
  `provider/id` before `generate.text`.
- **Generate errors:** `ctx.experimental.generate.text` throws on provider limits (e.g. „Free usage
  limit reached"); the tool `execute` can propagate it — the session shows
  `Konsultation fehlgeschlagen: …`.
- **Prompt hook:** `ctx.session.hook("prompt", cb)` provides mutable `event.prompt.text` and
  `event.metadata`. `@billing` → `expert:billing`; `mail@billing`, `@billing.md`, unknown names
  stay unchanged (lookbehind/lookahead over prefix characters and `(?![a-z0-9._/-])`).
- **Skill:** `ctx.skill.transform` + `Skill.ID.make/Skill.Name.make` + `path` (branded `AbsolutePath`)
  works; `ctx.skill.reload()` afterwards. `autoinvoke: false` does not set the skill automatically.
- **Loading:** the desktop app loads global `plugins` entries live (tools appeared in the running
  code-mode catalog without an app restart). A restart is still recommended.

## 6. Lifecycle & learning (empirically verified, M3/M4)

- **`session.context({sessionID})` provides a message list** with a `type` field per
  message: user messages carry the text in `.text` (plain string), assistant messages in
  `.content[]` (parts with `type: "text"`). System/synthetic noise has its own `type` values.
  `integration/transcript.ts` flattens this to `NUTZER:`/`ASSISTENT:` lines (cap 2,000 characters per
  message, global budget 12,000 characters).
- **`session.get({sessionID}).model`** is in the Promise API adapter a **plain** `ModelRef`
  (branded types only apply in the types, not at runtime). The lifecycle re-parses via
  `toModelRef` (export from `domain/consult.ts`) before it calls `generate.text`.
- **No `session.form`** in 2.2.5 → approval goes via `.pending/<id>.json`
  (full proposed `memory.md` text, `archiveAppend`, `baseFingerprint`) +
  `/expert apply <id>`. `apply` refuses on a diverging fingerprint (**stale**).
- **Command stub test:** `integration/commands.ts` only hooks into `ctx.command.transform` and
  `ctx.session` — a stub context (temp root, fake generate) is enough to test the complete
  lifecycle path (`scripts/command-smoke.ts`, `npm run smoke:commands`) deterministically.
- **Redaction** is case-insensitive (`password=GEHEIM` → `[REDACTED:env-secret]`); the
  `env-secret` rule keeps the variable-name prefix.
- **Redaction hardening (M4):** `src/redaction.ts` bundles 11 rules with a per-rule `build`
  callback (assignment rules keep the key and separator verbatim, only rotating the value);
  `src/generate.ts` (`redactedGenerate`/`redactionNote`) is the central guard — both
  call sites (`integration/commands.ts`, `integration/tools.ts`) run through it, a bypass is
  not possible. The count only goes into command output/tool metadata (`redactions: …`), never
  the content (no host logger in `@opencode/plugin`).
- **Hint (M4):** `integration/hint.ts` (`createHintController`) counts user messages per
  session in the plugin storage (`experts.hint.<sessionID>`, default threshold `hintAfter: 6`,
  clamp 0–100) and sets the hint as an instructions entry `experts.hint`
  (`session.instructions.entry.put/remove`). Storage/instructions errors are swallowed —
  the hint never blocks a session. `hint.onClean` (after `remember`) removes it.
- **History/undo (M4):** `storage/history.ts` (`takeSnapshot`, MAX 20, oldest are discarded on
  writing); `undo` verifies `fingerprint(memory) === meta.after`, otherwise
  `ExpertError("stale")` — newer hand edits are never silently discarded. The snapshot is
  consumed on success; `apply` creates the snapshot inside `applyProposal` before the first byte
  is written (under `withLock`).

## 7. RPC + GUI (M5 — verified against the 2.2.5 types)

- **Setup is sync-only:** `Setup` = `(ctx: SetupContext<D>) => Cleanup | void`. Async
  `setup` (Promise) is rejected by the host; only the server entry point (`MainSetup`) may return
  a Promise. Async belongs in `createKeyed`/`createLatest`.
- **`Plugin.define`** in the GUI path takes no top-level `id` field — the host assigns it.
- **Host modules stay external:** the bundle `require`s `solid-js/web`,
  `solid-js`, and `@opencode/plugin/gui` at runtime. A `node -e require(...)` of the CJS bundle fails on
  the `./gui` subpath — by design, these modules only resolve in the app runtime.
- **Module resolution:** GUI imports must hit the lists from `pluginSharedModules`/
  `pluginWindowModules`; `@opencode/client` is nested under
  `@opencode/plugin/node_modules/` and importable from there.
- **Types are loose:** both sides (handler and client) see open-record schemas as
  `unknown` — `ctx.client.rpc(Experts)` has to be typed via a cast onto the DTO interface.
- **Event schemas** need the literal `type: "object"` (index signature in the schema object);
  event names must not collide with method names.
- **Emit signature:** `registration.events.emit("changed", { name })` — separate arguments,
  no tuple. Registration via `ctx.rpc.register(Experts, handlers)`, teardown via
  `registration.dispose()`.
- **GUI host contracts:** `PanelTab` objects are cached; panel key
  `${plugin}:${id}`; regions among others `side`; `OpenOptions.tab` accepts
  `"open" | "preview" | "append" | "select"`.
- **Host primitives instead of own chrome:** `ctx.ui.Markdown`, `ctx.dialogs.confirm`,
  `ctx.toast.show`; routed session objects are frozen per visit — getters read at
  use time, never destructure.
- **Build:** the `gui()` Vite preset requires **vite ≥6** (`@opencode/plugin` declares
  `peerOptional`); vite 5 fails on peer resolution. `vite-plugin-solid` +
  `solid-js ^1.9` as dev deps, tsconfig with `jsx: "react-jsx"` and
  `jsxImportSource: "solid-js"`.

A manual runtime check of the GUI in the app (CRUD + apply flow) is still pending; the
types and build side is fully verified (typecheck, bundle 15.8 kB, smokes green).

## 8. Open small items (resolve while building, no blockers)

1. Format of `prompt.text` for `/expert new billing Hallo` — resolved: only arguments (`"new billing Hallo"`).
2. `session.context` message shape for the transcript cap — resolved, see section 6.
3. Whether global `plugins` entries are reloaded in desktop 2.2.5 without an app restart.
4. Model default of `experimental.generate.text` without `model` (we set it explicitly, if no expert model is set).
5. Whether the desktop composer dispatches plugin commands the same way as `session.command` (strongly assumed).

## 9. Result

No runtime mismatch. The target is **2.2.5**, not 2.5.1.
The [SPEC](./SPEC.md) has been corrected accordingly; M1–M5 are built, M3–M5 additionally
verified via the command stub smoke test and the bundle build respectively.