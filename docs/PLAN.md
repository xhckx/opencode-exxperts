# Upstream conformance plan

Goal: bring `plugins/experts` into algorithmic conformance with the original EXXETA/exxperts
(reference clone pinned at commit `b898e85`, v0.16.2). Strategy: port upstream *algorithms*,
adapted to the local plugin API and the local section model (`Chronos / Notes / Open items /
Waiting conversations` — a deliberate adaptation, kept). User-facing reason wording stays German;
docs and GUI labels are English.

Reference anchor: [CONFORMANCE.md](./CONFORMANCE.md) — upstream constants and algorithms with
file:line refs, pinned to `b898e85`. ADR: [0006-upstream-conformance](./adr/0006-upstream-conformance.md).

Working rules:
- Each step: red test first, then implementation, then green. Commit per step.
- Monitoring mechanism (drift checker / CI) is deferred — not built in this plan (Phase 3, deferred).
- Commit messages in English; user-facing command messages in German.
- Keep this file updated after each step (status checkboxes).

## Phase 0 — reference anchor

- [x] 0.1 Conformance reference doc with upstream constants/algorithms + file:line refs (`docs/CONFORMANCE.md`)
- [x] 0.2 ADR 0006 "upstream conformance" (`docs/adr/0006-upstream-conformance.md`)

## Phase 1 — test harness (`plugins/experts/test/conformance/`)

Fixture-based behavior tests pinning upstream output; runner via tsx, no test framework
(mirrors `scripts/smoke.ts` node:assert pattern). Add `npm run conformance` to
`plugins/experts/package.json`.

Status: renderer (`render.ts`), ground-truth generator (`generate.ts`) and runner (`run.ts`)
are written; the generator emits `fixtures/recall.json` from the pinned upstream module.

- [x] 1.1a Renderer `test/conformance/render.ts` (doc set → local on-disk memory + archive text)
- [x] 1.1b Ground-truth generator `test/conformance/generate.ts` (runs the pinned upstream pure
      module, writes `fixtures/*.json`)
- [x] 1.1c Runner `test/conformance/run.ts` (loads fixtures, renders doc set, runs local
      `recallText`, asserts order/total) + `conformance` npm script
- [ ] 1.2 Fixtures: extend generator to cover every algorithm being ported (scoring, ranking,
      recall, sidecar merge/trim, budget settle math, archive reason wording, growth-slack rule,
      consult trim markers)

## Phase 2 — implementation, in impact order (red → green, commit per step)

- [x] 2.1 Use-tracking sidecar `src/storage/use.ts`: read/record/trim,
      `USE_MAX_IDS = 5000`, 200 ms coalesced writes with `timer.unref()` + exit flush,
      merge-on-write (hits add, later day wins via ISO-day string compare),
      trim ranks last-asc then hits-asc, never throws, id regex `^[a-zA-Z0-9_-]{1,160}$`,
      sidecar under hidden dir per local convention (like `.pending/`, `.history/`);
      behavior test `scripts/use-smoke.ts` (`npm run smoke:use`)
- [x] 2.2 Eviction score: upstream `DEMOTION_SCORE` formula
      `{practiceWeight:3, factWeight:1, eventWeight:0, doneItemWeight:0, useCap:3, recencyWeight:2, recencyHorizonDays:365, sizeDivisor:50, sizeCap:4}`
      replacing local `{practice:4, fact:3, event:2, closed:1}` + `{use:3, recency:2, size:0.5}`;
      `useCount = marker uses + sidecar hits`; tie-break score → tokens desc → saved asc → id asc;
      pinned + open items excluded; demotion order: non-today saved first, then today's;
      `recordUse` wired into the recall/consult call sites — only shown note/archive
      rows with a real id count, conversation and chronos rows never (`countableRows`)
- [x] 2.3 Budget settle on read: settings file (`<root>/.settings/maintenance.json` under the
      expert dir, hidden-dir convention), settled-once flag, never the memory file;
      `MIN/MAX/DEFAULT = 10_000/80_000/20_000`;
      `to = min(MAX, max(MIN, max(DEFAULT, ceil(size·1.25/1000)·1000)))`;
      write path refuses out-of-range ("The memory budget must be between 10000 and 80000 tokens."),
      read path clamps silently; only a default budget is raised — an explicitly
      set budget is kept; lifecycle consumers read the effective budget
      (`effectiveBudgetTokens`: settings file once it exists, configured option while it does not)
- [x] 2.4 Recall: BM25 `k1=1.2 b=0.75` + DE/EN suffix stemming (floors per upstream) +
      prefix ≥5 chars + topic bonus 0.1 + date tie-break newest-first;
      stopword sets folded through `foldWordVariants`
- [x] 2.5 Undo restores archive lines (archive is append-only; undo rolls back memory only today —
      conform: archive lines of an undone proposal are removed on undo);
      the snapshot meta records the `archiveAppend` it took, `removeArchiveBlocks`
      takes exactly those lines back out (one occurrence per block, never an
      older line); `UndoResult.archiveBlocks` + German command message
- [x] 2.6 Growth slack 12 chars: `REVIEW_GROWTH_SLACK_CHARS = 12`, limit = sourceChars + 12;
      refusal message names the rule ("Review macht Notes kürzer — … sag denselben Punkt in
      weniger Worten"); `REVIEW_MAX_OPS = 24` (batch refusal: nothing applied),
      `REVIEW_MAX_TEXT_CHARS = 2000`, topic title 2–60 chars (no "#" marks, not punctuation);
      rules live in `domain/lifecycle/ops.ts` and apply to add/update/supersede; prompts and
      the review docstring state the rule; note ids are minted as before (a superseded id is
      reused by its replacement — the archive keeps the historical row)
- [x] 2.7 Two-stage remember + density targets: `REMEMBER_TAIL_SHARE=0.3`,
      `REMEMBER_MARGIN_SHARE=0.1`, `REMEMBER_PART_NOTE_CEILING_TOKENS=1_500`,
      `REMEMBER_PART_PARALLELISM=3`, `REMEMBER_CEILING_STEP_TOKENS=250`,
      `REMEMBER_SPLIT_DEPTH=2`; densities `compact|standard|rich`;
      constitution rule: "Must-keep material survives every density budget, including short-session
      caps: shed other material first, and exceed the target slightly rather than drop it."
      (stated verbatim in the stage-B prompt); the algorithm lives in
      `domain/lifecycle/two-stage.ts` (planning and measuring only, no calls), the prompt
      builders in `prompts/worker.ts` (part/final prompts, high-level and shortening
      retries, the unread-range sentence); orchestration in
      `domain/lifecycle/remember.ts`: a transcript over the effective budget is read in
      parts on up to three parallel lanes, a refused or empty part is read again in
      halves down to quarters (depth 2), a stretch still unread leaves its messages
      named in the final call; stage B is a single call — no outer retry loop,
      because local has no page-from-notes assembler and no failure-driven trigger
- [x] 2.8 Staged consult: exchange caps/trim markers —
      `CONSULT_QUESTION_MAX_CHARS=4_000` (error
      "consult question is too long: {len} characters exceeds the {max}-character limit"),
      `CONSULT_MAX_STACK_EXCHANGES=20`, `CONSULT_PRIOR_ANSWER_MAX_CHARS=2_000`,
      trim marker `"[earlier answer trimmed; full text was visible in the consult card]"`
      (append as `slice + "\n" + marker`), boundary cap `16_000`;
      prior exchanges rendered as "## Prior exchanges in this consult" ABOVE current question,
      `### Exchange {n}` numbered, intro line "These are earlier questions in this same consult and
      your own prior answers, re-fed so you can build on them…"; empty section omitted entirely
      (single-shot prompt unchanged)
      (constants, the trim and the section grammar live in `prompts/consult.ts`, the wire
      normalizer `normalizeConsultPriorExchanges` (stack cap, per-entry caps, boundary
      cut-not-refuse) in `domain/consult.ts`; the rules line names the earlier exchanges
      only when the section is present, so the single-shot prompt stays byte-identical;
      smoke pins the caps, the marker, the grammar and the end-to-end re-feed)
- [x] 2.9 pin/merge/move ops + removal guard —
      `PIN_PROTECTED_OPS=["archive","close"]` exported from `domain/lifecycle/ops.ts`;
      the guard fires on a pinned note before archive/close/drop apply
      (`"<id>" ist gepinnt — eine gepinnte Note ist die eigene des Nutzers
      und bleibt im Memory; formuliere sie um, oder lass sie, wie sie ist.`);
      new ops: `pin` (requires non-empty `because`, stamps `pin=true` on the
      marker, no unpin op — matches upstream "never unpin"), `merge` (first id
      survives and keeps its id, other members leave and are archived under
      their own ids with reason `zusammengeführt in <survivorId>`, the merged
      note takes the pin of its members — any member pinned → `pin: "true"`,
      growth rule measured against the SUM of members' line lengths, duplicate
      ids refuse with `steht zweimal in "ids"`, unknown id refuses with
      `Note "<id>" nicht gefunden`, cross-section refuses naming both sections),
      `move` (topic required, topic rules apply, "already under this topic"
      refused before the title rules); both worker prompts list the three new
      ops and the pin rule at both depths
      (grammar, `parseOps` and the prompt listings in `prompts/worker.ts`,
      apply cases + guard in `domain/lifecycle/ops.ts`; smoke pins the
      constants, the guard loop, the merge/move semantics and the prompt
      listings)

## Phase 3 — monitoring (DEFERRED)

- [ ] 3.1 Upstream drift checker / CI — deferred per user decision; do not build now.