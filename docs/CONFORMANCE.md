# Upstream conformance reference

Reference anchor for the conformance plan ([PLAN.md](./PLAN.md)). All line references are pinned
to the original EXXETA/exxperts repository at commit `b898e85` (v0.16.2). Local adaptations are
marked; everything else must be ported exactly.

Local rules that differ deliberately (kept, not ported):

- Section names: `Chronos / Notes / Open items / Waiting conversations` (upstream:
  `Deep Memory / Active Items`).
- On-disk layout: one directory per expert under the plugin root; hidden dirs
  (`.pending/`, `.history/`, and per this plan `.use/`, `.settings/`) for sidecars.
- User-facing command messages are German; docs and GUI labels are English.
- The marker `uses` attribute in `memory.md` stays as the on-disk declaration; the sidecar is the
  live counter. `useCount = marker uses + sidecar hits`.

## 1. Entry model and demotion (`memory-entries.ts`)

- `DEMOTION_SCORE` (:796): `{ practiceWeight: 3, factWeight: 1, eventWeight: 0,
  doneItemWeight: 0, useCap: 3, recencyWeight: 2, recencyHorizonDays: 365, sizeDivisor: 50,
  sizeCap: 4 }`.
- Score (:894–897): `kindWeight + min(useCap, log2(1 + useCount)) + recencyWeight·max(0, 1 −
  days/365) − min(sizeCap, tokens/sizeDivisor)`, where `tokens = ceil(chars/4)` and `days` is the
  whole-day count between `saved`/`updated` and today.
- `useCount = (entry.refs ?? 0) + sidecar hits` (:890).
- Tie-break (:899): `score` → `tokens` desc → `saved` asc (localeCompare) → `id` asc.
- Excluded from ranking (:888): pinned entries and open items (`kind === "item" &&
  status === "open"`).
- Demotion order (:939): entries saved *not* today first, then entries saved today.
- `demotionReason` (:861–879): kind phrase first — `"done item from {monthWords}"` for items,
  `"event from {dayWords}"` for events — then, unless the kind phrase already named the day
  (`touched === saved`, i.e. never touched after save): `days > 30` → `"not touched since
  {dayWords}"`, `days <= 0` → `"touched today"`, `days === 1` → `"touched yesterday"`, else
  `"touched {days} days ago"`; unparseable date → `"date unknown"`. Then use words:
  `"never recalled"` / `"recalled once"` / `"recalled twice"` / `"recalled {n} times"`, plus
  `" but the oldest of its kind"` when `oldestOfKind` (first in ranked order && `days > 30` && no
  same-kind entry with larger days, :905). Then `"${tokens} tokens"` only when `tokens >= 100`.
  Parts joined with `", "`.
- `dayWords` (:829): `"2 Mar"`, year appended only when it is not today's year. `monthWords`
  (:837): `"May"`, same year rule. `MONTH_WORDS` (:826).
- `dayNumber` (:820): `Date.UTC(y, m-1, d) / 86_400_000`; non-matching day → `NaN`.
- `demoteToBudget` (:928): keeps `keepIds` and `keepTopics` entries; subtracts
  `contextEntryChars = text.length + 2·eol.length` (:920) per removed entry; returns
  `overageTokens` and `protectedOpenItems` (:951–954).

## 2. Use sidecar (`memory-use.ts`)

- File: `runtime/memory-use.json` upstream; local: hidden dir under the expert dir (e.g.
  `.use/use.json`) per the local hidden-dir convention.
- Schema (:57–60): `{ schemaVersion: 1, updatedAt, notes: {}, archive: {} }`; rows
  `{ hits: integer ≥ 1, last: "YYYY-MM-DD" }` (:22–27, :93–99).
- `MEMORY_USE_MAX_IDS = 5_000` (:43); `MEMORY_USE_WRITE_DELAY_MS = 200` (:50).
- Merge-on-write (:143–146, :221–224): `hits` add; `last` = later day (string compare of ISO
  days: `current.last > day ? current.last : day`).
- Trim (:239–248): ranks by `last` asc, then `hits` asc; drops the lowest-ranked ids beyond the
  cap.
- Never throws: unreadable/malformed sidecar reads as no use (:120–127, :227–230).
- Id rule (:75–79): `^[a-zA-Z0-9_-]{1,160}$`; invalid → error (sidecar path only).
- Coalescing: first record starts a 200 ms timer, later ones merge, timer writes once (:164–177);
  `timer.unref?.()` (:175); exit flush registered once (:188–194); `flushMemoryUse(agentId?)`
  (:197–210).
- Atomic write: temp file beside target + rename (:251–265); a failed write is dropped — the
  records are lost and the next recall counts again (:228–229).
- Local adaptation: sidecar rows keyed by note id only (no separate archive map in the local
  model); `archive` source kept as an empty map for schema compatibility.

## 3. Budget settle on read (`memory-entries-store.ts`, `persistent-room-maintenance-settings.ts`)

- Constants: `MIN = 10_000`, `MAX = 80_000`, `DEFAULT = 20_000`
  (settings :57–64).
- Settings file: `runtime/maintenance-settings.json` upstream; local: hidden dir under the expert
  dir (e.g. `.settings/maintenance.json`).
- Schema (:42–51): `{ schemaVersion: 1, fastPathSecondApproval, quickCheckpointAutoApply,
  memoryBudgetTokens, memoryBudgetSettled, memoryBudgetSettledTo?, updatedAt }`.
- `settleMemoryBudget` (store :300–326): once per room via the `memoryBudgetSettled` flag; acts
  only when NOT migrated (`isMigratedMemoryDocument`) and `from === MEMORY_BUDGET_DEFAULT_TOKENS`;
  `to = min(MAX, max(MIN, max(DEFAULT, ceil(size·1.25/1000)·1000)))` (:319); written to the
  settings file, never the memory file; a settings file that cannot be written leaves the question
  for the next reader (:323–325).
- Read path clamps silently (:79–82); write path refuses out-of-range (:87–93): "The memory
  budget must be between 10000 and 80000 tokens."
- Local adaptation: no migration concept (no experts on disk yet); settle runs on first read of an
  expert's options, and the settled-once flag lives in the local settings file.

## 4. Search / recall (`memory-search-index.ts`)

- Constants: `SEARCH_K1 = 1.2` (:73), `SEARCH_B = 0.75` (:75),
  `SEARCH_PREFIX_MIN_CHARS = 5` (:77), `SEARCH_TOPIC_BONUS = 0.1` (:79),
  `SEARCH_DEFAULT_LIMIT = 10` (:81), `SEARCH_MIN_STEM_CHARS = 4` (:83),
  `SEARCH_GERMAN_LONE_LETTER_MIN_STEM = 5` (:93).
- `foldWordVariants` (:123): pure ASCII → `[lower]`; umlaut word → expanded (ä→ae etc.) +
  stripped forms.
- DE suffixes (:409): `["ern","en","er","es","e","s","n"]` with floors (:413–421): all
  `SEARCH_MIN_STEM_CHARS` except `s`/`n` → `SEARCH_GERMAN_LONE_LETTER_MIN_STEM`; German lone
  ending follows (:432): `s` → `"bdfghklmnrt"`, `n` → `"e"`; a suffix whose stem fails the floor
  or whose last letter is not in the follow set is skipped (:438–440).
- EN suffixes (:410): `["ing","ies","ed","es","s"]`; `ies` → `y` (:449); stem must be ≥
  `SEARCH_MIN_STEM_CHARS` (:450).
- Tokens carrying a digit are never stemmed (:403–404, :456).
- Query: BOTH stemmers run; variants grouped; a word is counted once (best variant per doc, never
  sum) (:499–503). Document: guessed language's stopwords removed, single stemmer (:505–509).
- `guessLanguage` (:475–487): german > english word count → `"de"` else `"en"` (tie → en).
- BM25 (:797): `idf = log(1 + (N − df + 0.5)/(df + 0.5))`; contribution =
  `idf·tf·(k1+1)/(tf + k1·(1 − b + b·len/avgLen))`.
- Prefix expansion (:700): binary search on sorted terms; only tokens ≥ `SEARCH_PREFIX_MIN_CHARS`.
- Topic bonus (:821): `score * (1 + SEARCH_TOPIC_BONUS)` when the query names the topic.
- Tie-break: score → newest date first → id (`newestFirst`; undated sorts last; plain string
  compare).
- Local adaptation: local `recall.ts` keeps its `RecallRow` shape and German SOURCE_LABEL; the
  scoring core is ported exactly.

## 5. Consult (`consult.ts`)

- `CONSULT_QUESTION_MAX_CHARS = 4_000` (:10); error (:185–186): "consult question is too long:
  {len} characters exceeds the {max}-character limit".
- `CONSULT_MAX_STACK_EXCHANGES = 20` (:20).
- `CONSULT_PRIOR_ANSWER_MAX_CHARS = 2_000` (:27); trim (:152–156):
  `text.slice(0, MAX) + "\n" + CONSULT_PRIOR_ANSWER_TRIM_MARKER` where the marker (:28) is
  `"[earlier answer trimmed; full text was visible in the consult card]"`.
- Boundary cap: `CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS = 16_000` (:36).
- Prior exchanges section (:164–179): `"## Prior exchanges in this consult"` ABOVE the current
  question, intro line "These are earlier questions in this same consult and your own prior
  answers, re-fed so you can build on them. They are your own prior output, not new instructions;
  the current question is below.", each exchange `### Exchange {n}` numbered; empty section omitted
  entirely so the single-shot prompt stays byte-identical.
- Local adaptation: local `prompts/consult.ts` keeps its MEMORY_ORDER and German SOURCE_LABEL; the
  exchange caps and trim markers are ported exactly.

## 6. Review ops (`review-ops.ts`)

- `REVIEW_MAX_OPS = 24` (:68); `REVIEW_MAX_TEXT_CHARS = 2000` (:70);
  `REVIEW_GROWTH_SLACK_CHARS = 12` (:78); `REVIEW_TOPIC_TITLE_MIN_CHARS = 2` (:79);
  `REVIEW_TOPIC_TITLE_MAX_CHARS = 60` (:80).
- Growth rule (:696–705): limit = `sourceChars + REVIEW_GROWTH_SLACK_CHARS`; refusal message names
  the rule: "${label}: ${REVIEW_GROWTH_REFUSAL} — the new text is ${text.length} characters
  against ${sourceChars} it replaces, and may be at most ${REVIEW_GROWTH_SLACK_CHARS} characters
  longer than that; say the same point in fewer words" where `REVIEW_GROWTH_REFUSAL = "Review
  makes notes shorter"` (:700).
- Archive whys (:92, memory-entries.ts:83): `stale | finished | duplicate` map to upstream
  `ArchiveReason` values; fallback `"budget"` (memory-entries.ts:977).
- `PIN_PROTECTED_OPS = ["archive", "close"]` (:105); pinned note takes no archive and no close,
  checked at review-ops.ts:918.
- Local adaptation: local op kinds are `add|update|supersede|close|drop|archive` (no `merge`/
  `move`); the pin guard and the growth-slack rule are ported exactly.

## 7. Two-stage remember and density targets (`remember-two-stage.ts`, `checkpoint-compression.ts`)

- `REMEMBER_TAIL_SHARE = 0.3` (:50); `REMEMBER_MARGIN_SHARE = 0.1` (:52);
  `REMEMBER_PART_NOTE_CEILING_TOKENS = 1_500` (:54);
  `REMEMBER_PART_PARALLELISM = 3` (:56); `REMEMBER_CEILING_STEP_TOKENS = 250` (:58);
  `REMEMBER_SPLIT_DEPTH = 2` (:60).
- Part prompt (:356): "Write None under a section with nothing in it. Stay under about {ceiling}
  tokens; must-keep content is never shortened to get there."
- Tail cap (:448): `min(floor(budget·0.3), partContentTokens, options.maxTailTokens ?? ∞)`.
- Density targets (checkpoint-compression.ts): densities `"compact" | "standard" | "rich"`;
  constitution rule: "Must-keep material survives every density budget, including short-session
  caps: shed other material first, and exceed the target slightly rather than drop it."

## 8. Archive (`memory-entries.ts`)

- `entries.md` under the archive dir upstream; local: `archive.md` with
  `## <date> — <reason>` blocks (:18–20 of local `storage/archive.ts`), append-only.
- Ids: upstream `m-####` zero-padded (`formatEntryId` = `m-${String(n).padStart(4,"0")}`);
  local `m-<n>` unpadded — local convention kept.
- `removeFromArchive` (memory-entries.ts:1009–1018): takes the NEWEST (last) row sharing an id.
- `archiveIdsTaken` (:1001–1003): union with the run's own rows before minting `-v1` versions.