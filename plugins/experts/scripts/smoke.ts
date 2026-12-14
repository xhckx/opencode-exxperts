import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { createExpert, getExpert, listExperts, removeExpert, updateExpert } from "../src/domain/registry.js"
import { expertPaths, deriveName, ExpertError } from "../src/storage/paths.js"
import { parseExpertDocument } from "../src/storage/expert.js"
import { memoryStats, splitMemory } from "../src/storage/memory.js"
import { parseArguments } from "../src/integration/commands.js"
import { extractDate, normalizeText, recallText, countableRows } from "../src/domain/recall.js"
import { rewriteExpertMentions } from "../src/integration/prompt-hook.js"
import {
  consultExpert,
  formatModelRef,
  parseModelRef,
  normalizeConsultPriorExchanges,
} from "../src/domain/consult.js"
import {
  buildConsultPrompt,
  CONSULT_QUESTION_MAX_CHARS,
  CONSULT_MAX_STACK_EXCHANGES,
  CONSULT_PRIOR_ANSWER_MAX_CHARS,
  CONSULT_PRIOR_ANSWER_TRIM_MARKER,
  CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS,
} from "../src/prompts/consult.js"
import { readOptions } from "../src/options.js"
import { redactSecrets } from "../src/redaction.js"
import { estimateTokens } from "../src/storage/memory.js"
import {
  REMEMBER_TAIL_SHARE,
  REMEMBER_MARGIN_SHARE,
  REMEMBER_PART_NOTE_CEILING_TOKENS,
  REMEMBER_PART_PARALLELISM,
  REMEMBER_CEILING_STEP_TOKENS,
  REMEMBER_SPLIT_DEPTH,
  baseDensityTarget,
  effectiveDensityTarget,
  rememberPartsTargetTokens,
  unitsOf,
  packParts,
  pickTail,
  splitTextAtParagraphs,
  splitRememberStretch,
  countPartNoteMustKeeps,
  countBodyMustKeeps,
  missingKeepRequests,
  planRememberParts,
  RememberTooLargeError,
  type RememberItem,
} from "../src/domain/lifecycle/two-stage.js"
import {
  rememberPartPrompt,
  rememberFinalPrompt,
  rememberPartShortenPrompt,
  withHighLevelLines,
} from "../src/prompts/worker.js"
import { appendEvent, fingerprint } from "../src/storage/events.js"
import { addWaitingConversation, clearWaiting, emptyMemory, getSection, parseNotes, parseWaiting, renderNotes } from "../src/storage/memory.js"
import { applyBudget, DEMOTION_SCORE } from "../src/domain/budget.js"
import {
  emptyUse,
  readUse,
  flushUse,
  type UseRecord,
} from "../src/storage/use.js"
import {
  maintenancePath,
  readMaintenance,
  writeMaintenance,
  settleBudget,
  effectiveBudgetTokens,
  MEMORY_BUDGET_MIN_TOKENS,
  MEMORY_BUDGET_MAX_TOKENS,
  MEMORY_BUDGET_DEFAULT_TOKENS,
} from "../src/storage/maintenance.js"
import { removeArchiveBlocks } from "../src/storage/archive.js"
import {
  applyOps,
  REVIEW_MAX_OPS,
  REVIEW_MAX_TEXT_CHARS,
  REVIEW_GROWTH_SLACK_CHARS,
  REVIEW_TOPIC_TITLE_MIN_CHARS,
  REVIEW_TOPIC_TITLE_MAX_CHARS,
  REVIEW_GROWTH_REFUSAL,
  PIN_PROTECTED_OPS,
} from "../src/domain/lifecycle/ops.js"
import { applyProposal, proposalsFor, rejectProposal, undo, type LifecycleDeps } from "../src/domain/lifecycle/shared.js"
import { remember } from "../src/domain/lifecycle/remember.js"
import { memorize } from "../src/domain/lifecycle/memorize.js"
import { review } from "../src/domain/lifecycle/review.js"
import { parseOps, parseRemember, memorizePrompt, reviewPrompt } from "../src/prompts/worker.js"

const root = await mkdtemp(join(tmpdir(), "experts-smoke-"))

try {
  assert.equal(deriveName("Rechnungsstellung & Mahnwesen"), "rechnungsstellung-mahnwesen")
  assert.deepEqual(parseArguments("/expert new billing Billing Team"), ["new", "billing", "Billing", "Team"])
  assert.deepEqual(parseArguments('/expert new billing "Billing Team"'), ["new", "billing", "Billing Team"])
  assert.deepEqual(parseArguments('show billing'), ["show", "billing"])

  const created = await createExpert(root, { title: "Billing", name: "billing", description: "Rechnungen" })
  assert.equal(created.name, "billing")
  assert.equal(created.memory.notes, 0)

  const paths = expertPaths(root, "billing")
  const expertText = await readFile(paths.expert, "utf8")
  const memoryText = await readFile(paths.memory, "utf8")
  const parsed = parseExpertDocument(expertText, "billing")
  assert.equal(parsed.meta.title, "Billing")
  assert.equal(parsed.meta.model, null)
  assert.ok(memoryText.includes("## Waiting conversations"))

  const listed = await listExperts(root)
  assert.equal(listed.length, 1)
  assert.equal(listed[0]?.title, "Billing")

  await updateExpert(root, "billing", { instructions: "Antworte knapp.", model: "anthropic/claude-sonnet-5-5" })
  const detail = await getExpert(root, "billing")
  assert.equal(detail.instructions, "Antworte knapp.")
  assert.equal(detail.model, "anthropic/claude-sonnet-5-5")

  const stats = memoryStats(
    ["# Memory: X", "", "## Chronos", "- 2026-01-01 — Start", "", "## Notes", "<!-- e: id=m-1 kind=fact -->", "- A", "", "## Open items", "", "## Waiting conversations", "### Sitzung", "Text", ""].join("\n"),
  )
  assert.equal(stats.notes, 1)
  assert.equal(stats.waiting, 1)
  assert.equal(stats.chronos, 1)
  assert.equal(splitMemory(memoryText).sections.get("Notes"), "")

  assert.equal(normalizeText("Über 55.000 € im März 2025"), "ueber 55000 € im maerz 2025")
  assert.equal(normalizeText("Rechnung vom 12.03.2025"), "rechnung vom 2025-03-12")
  assert.equal(extractDate("Stand: 12. März 2025"), "2025-03-12")
  assert.equal(extractDate("2025-03-12"), "2025-03-12")

  const memoryWithNotes = [
    "# Memory: Billing",
    "",
    "## Chronos",
    "- 2025-03-12 — Erste Sitzung",
    "",
    "## Notes",
    "### Mahnwesen",
    "<!-- e: id=m-1 kind=practice uses=3 saved=2025-03-12 -->",
    "- Mahnungen laufen über SAP; Eskalation nach 30 Tagen.",
    "### Rabatte",
    "<!-- e: id=m-2 kind=fact uses=0 saved=2025-04-01 -->",
    "- Staffelrabatt ab 55.000 Euro Umsatz.",
    "",
    "## Open items",
    "<!-- e: id=o-1 kind=event uses=0 saved=2025-04-02 -->",
    "- Klärung mit Steuerberatung offen.",
    "",
    "## Waiting conversations",
    "### Sitzung vom 10.04.2025",
    "Kunde fragt nach Rechnungsstellung im Ausland.",
    "",
  ].join("\n")
  await writeFile(expertPaths(root, "billing").memory, memoryWithNotes)
  await writeFile(
    expertPaths(root, "billing").archive,
    ["# Archive: Billing", "", "## Alt", "Alte Regel: Skonto 2% bei 14 Tagen.", ""].join("\n"),
  )

  const recall = recallText({
    name: "billing",
    query: "Rechnung Ausland",
    memory: memoryWithNotes,
    archive: await readFile(expertPaths(root, "billing").archive, "utf8"),
  })
  assert.ok(recall.rows.some((row) => row.source === "conversation"))
  assert.equal(recall.rows[0]?.date, "2025-04-10")

  const archiveHits = recallText({
    name: "billing",
    query: "Skonto",
    memory: memoryWithNotes,
    archive: await readFile(expertPaths(root, "billing").archive, "utf8"),
  })
  assert.equal(archiveHits.rows[0]?.source, "archive")

  const notesHits = recallText({ name: "billing", query: "Mahnung", memory: memoryWithNotes, archive: "" })
  assert.equal(notesHits.rows[0]?.id, "m-1")

  // A recall only counts what it actually showed: note and archive rows with a
  // real id; conversation and chronos rows, and rows without one, never count.
  assert.deepEqual(
    countableRows([
      { date: null, source: "note", text: "x", id: "m-1" },
      { date: null, source: "conversation", text: "y", id: "c-1" },
      { date: null, source: "chronos", text: "z", id: "h-1" },
      { date: null, source: "archive", text: "w" },
    ]),
    [{ id: "m-1", source: "note" }],
  )

  const rewrites = rewriteExpertMentions("@billing Wie läuft das Mahnwesen?", new Set(["billing"]))
  assert.equal(rewrites.text, "expert:billing Wie läuft das Mahnwesen?")
  assert.deepEqual(rewrites.experts, ["billing"])
  assert.equal(rewriteExpertMentions("mail@billing", new Set(["billing"])).text, "mail@billing")
  assert.equal(rewriteExpertMentions("@billing.md", new Set(["billing"])).text, "@billing.md")
  assert.equal(rewriteExpertMentions("@unknown hi", new Set(["billing"])).text, "@unknown hi")

  assert.equal(formatModelRef(parseModelRef("anthropic/claude-sonnet-5-5")), "anthropic/claude-sonnet-5-5")
  assert.equal(parseModelRef("kaputt"), undefined)

  const options = readOptions({ root, defaultModel: "openai/gpt-5" })
  let consultPrompt = ""
  const consulted = await consultExpert({
    root,
    options,
    name: "billing",
    question: "Wie läuft das Mahnwesen?",
    generate: async (request) => {
      consultPrompt = request.prompt
      assert.equal(request.model?.providerID, "anthropic")
      assert.equal(request.model?.id, "claude-sonnet-5-5")
      return { text: "Über SAP, Eskalation nach 30 Tagen." }
    },
  })
  assert.match(consultPrompt, /Mahnungen laufen über SAP/)
  assert.match(consultPrompt, /Wie läuft das Mahnwesen\?/)
  assert.equal(consulted.text, "Über SAP, Eskalation nach 30 Tagen.")
  assert.equal(consulted.model, "anthropic/claude-sonnet-5-5")
  assert.equal(await readFile(expertPaths(root, "billing").memory, "utf8"), memoryWithNotes)

  // A consult counts only what its prompt actually showed: the note rows are
  // recorded, conversation and chronos rows never count.
  flushUse("billing")
  const usedAfterConsult = readUse(root, "billing")
  assert.ok((usedAfterConsult.notes["m-1"]?.hits ?? 0) >= 1)
  assert.deepEqual(usedAfterConsult.archive, {})

  // --- 2.8 Staged consult: caps, trim marker, prior-exchange grammar -----------
  assert.equal(CONSULT_QUESTION_MAX_CHARS, 4_000)
  assert.equal(CONSULT_MAX_STACK_EXCHANGES, 20)
  assert.equal(CONSULT_PRIOR_ANSWER_MAX_CHARS, 2_000)
  assert.equal(CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS, 16_000)
  assert.equal(
    CONSULT_PRIOR_ANSWER_TRIM_MARKER,
    "[earlier answer trimmed; full text was visible in the consult card]",
  )

  const consultFixture = {
    title: "Billing",
    name: "billing",
    description: "Rechnungen",
    instructions: "",
    memoryText: "# Memory\n\n## Notes\n\n(keine)\n",
  }

  // A single consult has no prior exchanges: the section is omitted entirely
  // and the single-shot prompt stays unchanged.
  const singleShot = buildConsultPrompt({
    expert: consultFixture,
    question: "Wie läuft das Mahnwesen?",
    hits: [],
    budgetTokens: 20_000,
  })
  assert.ok(!singleShot.prompt.includes("## Prior exchanges in this consult"))

  // A question over the cap is refused with the verbatim message.
  assert.throws(
    () =>
      buildConsultPrompt({
        expert: consultFixture,
        question: "x".repeat(CONSULT_QUESTION_MAX_CHARS + 1),
        hits: [],
        budgetTokens: 20_000,
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        `consult question is too long: ${String(CONSULT_QUESTION_MAX_CHARS + 1)} characters exceeds the ${String(CONSULT_QUESTION_MAX_CHARS)}-character limit`,
  )

  // A stacked consult: the section sits ABOVE the current question, exchanges
  // are numbered, an over-cap prior answer is re-fed trimmed with the honest
  // marker, an at-or-under-cap answer is re-fed verbatim.
  const longAnswer = "a".repeat(CONSULT_PRIOR_ANSWER_MAX_CHARS + 100)
  const staged = buildConsultPrompt({
    expert: consultFixture,
    question: "Und jetzt?",
    hits: [],
    priorExchanges: [
      { question: "Frage eins?", answerMarkdown: "Antwort eins." },
      { question: "Frage zwei?", answerMarkdown: longAnswer },
    ],
    budgetTokens: 20_000,
  })
  assert.ok(staged.prompt.includes("## Prior exchanges in this consult"))
  assert.ok(
    staged.prompt.indexOf("## Prior exchanges in this consult") < staged.prompt.indexOf("## Frage"),
  )
  assert.ok(
    staged.prompt.includes(
      "These are earlier questions in this same consult and your own prior answers, re-fed so you can build on them.",
    ),
  )
  assert.ok(staged.prompt.includes("### Exchange 1"))
  assert.ok(staged.prompt.includes("### Exchange 2"))
  assert.ok(staged.prompt.includes("Question: Frage zwei?"))
  assert.ok(staged.prompt.includes("Antwort eins."))
  assert.ok(
    staged.prompt.includes(
      `Your answer: ${longAnswer.slice(0, CONSULT_PRIOR_ANSWER_MAX_CHARS)}\n${CONSULT_PRIOR_ANSWER_TRIM_MARKER}`,
    ),
  )

  // The wire boundary normalizes: an absent field is a single consult, the
  // exchange list is capped and re-validated, an over-boundary answer is cut
  // at the wire limit instead of refused.
  assert.deepEqual(normalizeConsultPriorExchanges(undefined), [])
  assert.throws(
    () => normalizeConsultPriorExchanges("x" as unknown),
    (error: unknown) => error instanceof Error && error.message === "priorExchanges must be an array",
  )
  const manyExchanges = Array.from({ length: CONSULT_MAX_STACK_EXCHANGES }, () => ({
    question: "F?",
    answerMarkdown: "A.",
  }))
  assert.throws(
    () => normalizeConsultPriorExchanges(manyExchanges),
    (error: unknown) =>
      error instanceof Error &&
      error.message === `priorExchanges exceeds the ${String(CONSULT_MAX_STACK_EXCHANGES)}-exchange stack cap`,
  )
  assert.throws(
    () => normalizeConsultPriorExchanges([{ question: "", answerMarkdown: "A." }]),
    /priorExchanges\[0\]\.question is required/,
  )
  assert.throws(
    () => normalizeConsultPriorExchanges([{ question: "x".repeat(CONSULT_QUESTION_MAX_CHARS + 1), answerMarkdown: "A." }]),
    /priorExchanges\[0\]\.question is too long/,
  )
  assert.throws(
    () => normalizeConsultPriorExchanges([{ question: "F?", answerMarkdown: "" }]),
    /priorExchanges\[0\]\.answerMarkdown is required/,
  )
  const normalizedExchange = normalizeConsultPriorExchanges([
    { question: "F?", answerMarkdown: "b".repeat(CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS + 50) },
  ])
  assert.equal(normalizedExchange[0]?.answerMarkdown.length, CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS)

  // End to end: consultExpert re-feeds the prior exchanges into the generated prompt.
  let stagedPrompt = ""
  await consultExpert({
    root,
    options,
    name: "billing",
    question: "Und jetzt?",
    priorExchanges: [{ question: "Wie läuft das Mahnwesen?", answerMarkdown: "Über SAP." }],
    generate: async (request) => {
      stagedPrompt = request.prompt
      return { text: "Antwort." }
    },
  })
  assert.ok(stagedPrompt.includes("### Exchange 1"))
  assert.ok(stagedPrompt.includes("Question: Wie läuft das Mahnwesen?"))
  assert.ok(stagedPrompt.includes("Your answer: Über SAP."))

  // --- M3: Redaction, Events, Notes, Budget, Ops ---
  const secret = redactSecrets("Token sk-abcDEF1234567890abcd und password=geheim")
  assert.ok(secret.count >= 2)
  assert.ok(secret.text.includes("[REDACTED:openai-key]"))
  assert.ok(secret.text.includes("[REDACTED:env-secret]"))
  assert.equal(redactSecrets("Rechnung über 55.000 Euro am 12.03.2025").count, 0)

  const eventsPath = expertPaths(root, "billing").events
  const sha1 = await appendEvent(eventsPath, { type: "test", detail: "x" })
  const sha2 = await appendEvent(eventsPath, { type: "test", detail: "y" })
  assert.notEqual(sha1, sha2)
  const eventsText = await readFile(eventsPath, "utf8")
  assert.equal((eventsText.match(/sha=/g) ?? []).length, 2)

  const noteSection = [
    "### Topic",
    "<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=2 -->",
    "- Eins",
    "- Zwei",
    "",
    "### Zwei",
    "<!-- e: id=m-2 kind=practice saved=2025-02-01 uses=0 -->",
    "- Drei",
  ].join("\n")
  const parsedNotes = parseNotes(noteSection)
  assert.equal(parsedNotes.length, 2)
  assert.equal(parsedNotes[0]?.topic, "Topic")
  assert.equal(parsedNotes[0]?.attrs.uses, "2")
  const renderedNotes = renderNotes(parsedNotes)
  assert.ok(renderedNotes.includes("<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=2 -->"))
  assert.ok(renderedNotes.includes("### Zwei"))

  const opsMemory = [
    "# Memory: Ops",
    "",
    "## Chronos",
    "",
    "## Notes",
    "### A",
    "<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=0 -->",
    "- Alter Text der deutlich länger ist",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const opsShort = applyOps(opsMemory, [{ op: "update", id: "m-1", text: "- Kurz" }], "2026-03-05")
  assert.deepEqual(opsShort.applied, ["update m-1"])
  assert.ok(getSection(opsShort.memory, "Notes").includes("- Kurz"))
  const opsGrow = applyOps(opsShort.memory, [{ op: "update", id: "m-1", text: "- Deutlich längere Fassung als vorher" }], "2026-03-05")
  assert.ok(opsGrow.warnings.some((warning) => warning.includes("Review macht Notes kürzer")))
  assert.ok(getSection(opsGrow.memory, "Notes").includes("- Kurz"))
  const opsDrop = applyOps(opsGrow.memory, [{ op: "drop", id: "m-1", reason: "veraltet" }], "2026-03-05")
  assert.equal(parseNotes(getSection(opsDrop.memory, "Notes")).length, 0)
  assert.equal(opsDrop.archiveBlocks.length, 1)
  assert.match(opsDrop.archiveBlocks[0] ?? "", /veraltet/)
  const opsAdd = applyOps(opsGrow.memory, [{ op: "add", topic: "Neu", text: "- Neue Note", kind: "practice" }], "2026-03-05")
  assert.equal(parseNotes(getSection(opsAdd.memory, "Notes")).length, 2)

  // --- 2.6: growth slack, op/text caps, topic titles ---
  assert.equal(REVIEW_MAX_OPS, 24)
  assert.equal(REVIEW_MAX_TEXT_CHARS, 2000)
  assert.equal(REVIEW_GROWTH_SLACK_CHARS, 12)
  assert.equal(REVIEW_TOPIC_TITLE_MIN_CHARS, 2)
  assert.equal(REVIEW_TOPIC_TITLE_MAX_CHARS, 60)
  assert.equal(REVIEW_GROWTH_REFUSAL, "Review macht Notes kürzer")

  // The rule is source plus the slack: a rewording that fits inside it is
  // applied, and the first character beyond it is a refusal that names the rule.
  const slackBase = [
    "# Memory: Slack",
    "",
    "## Chronos",
    "",
    "## Notes",
    "### A",
    "<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=0 -->",
    "- Kurz",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const slackFit = applyOps(slackBase, [{ op: "update", id: "m-1", text: "- Kurzer" }], "2026-03-05")
  assert.deepEqual(slackFit.applied, ["update m-1"])
  assert.ok(getSection(slackFit.memory, "Notes").includes("- Kurzer"))

  // +13 over the source is the first refusal: source 6, limit 6+12=18, text 19.
  const slackOver = applyOps(slackBase, [{ op: "update", id: "m-1", text: `- ${"x".repeat(17)}` }], "2026-03-05")
  assert.equal(slackOver.applied.length, 0)
  assert.ok(slackOver.warnings.some((warning) => warning.includes("Review macht Notes kürzer")))
  assert.ok(slackOver.warnings.some((warning) => warning.includes("ist 19 Zeichen lang gegenüber 6")))
  assert.ok(getSection(slackOver.memory, "Notes").includes("- Kurz"))

  // A text longer than the cap is refused, and the growth rule is named too.
  const tooLong = applyOps(slackBase, [{ op: "update", id: "m-1", text: `- ${"a".repeat(2000)}` }], "2026-03-05")
  assert.equal(tooLong.applied.length, 0)
  assert.ok(tooLong.warnings.some((warning) => warning.includes("der Text ist 2002 Zeichen")))
  assert.ok(tooLong.warnings.some((warning) => warning.includes("höchstens 2000 Zeichen")))

  // More ops than the cap refuse the whole batch: nothing is applied, and the
  // message names the rule.
  const manyOps = Array.from({ length: 25 }, (_unused, index) => ({
    op: "add" as const,
    topic: `Thema ${index}`,
    text: "- Note",
  }))
  const tooMany = applyOps(slackBase, manyOps, "2026-03-05")
  assert.equal(tooMany.applied.length, 0)
  assert.equal(tooMany.memory, slackBase)
  assert.ok(tooMany.warnings.some((warning) => warning.includes("es werden höchstens 24 angewendet")))

  // A topic title is 2–60 characters, without "#" marks, and not punctuation.
  const hashTitle = applyOps(slackBase, [{ op: "add", topic: "# Hack", text: "- Note" }], "2026-03-05")
  assert.ok(hashTitle.warnings.some((warning) => warning.includes('ohne "#" Überschriftenzeichen')))
  assert.equal(hashTitle.applied.length, 0)
  const shortTitle = applyOps(slackBase, [{ op: "add", topic: "x", text: "- Note" }], "2026-03-05")
  assert.ok(shortTitle.warnings.some((warning) => warning.includes("2–60 Zeichen")))
  assert.equal(shortTitle.applied.length, 0)
  const longTitle = "t".repeat(61)
  const longTopic = applyOps(slackBase, [{ op: "add", topic: longTitle, text: "- Note" }], "2026-03-05")
  assert.ok(longTopic.warnings.some((warning) => warning.includes("2–60 Zeichen")))
  assert.equal(longTopic.applied.length, 0)
  const punctTitle = applyOps(slackBase, [{ op: "add", topic: "::", text: "- Note" }], "2026-03-05")
  assert.ok(punctTitle.warnings.some((warning) => warning.includes("Interpunktion")))
  assert.equal(punctTitle.applied.length, 0)
  const goodTitle = applyOps(slackBase, [{ op: "add", topic: "Thema", text: "- Note" }], "2026-03-05")
  assert.deepEqual(goodTitle.applied, ["add m-2 (Thema)"])

  // supersede is measured against what it replaces: the old note's text, and
  // the same growth rule holds.
  const supBase = [
    "# Memory: Super",
    "",
    "## Chronos",
    "",
    "## Notes",
    "### A",
    "<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=0 -->",
    "- Alt",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const supFit = applyOps(supBase, [{ op: "supersede", id: "m-1", topic: "Bestand", text: "- Neu" }], "2026-03-05")
  // The old note leaves the live list, so the id is minted again: the archive
  // keeps the historical row under the same id.
  assert.deepEqual(supFit.applied, ["supersede m-1", "add m-1 (ersetzt m-1)"])
  const supOver = applyOps(supBase, [{ op: "supersede", id: "m-1", topic: "Bestand", text: `- ${"x".repeat(17)}` }], "2026-03-05")
  assert.ok(supOver.warnings.some((warning) => warning.includes("Review macht Notes kürzer")))
  assert.ok(getSection(supOver.memory, "Notes").includes("- Alt"))

  // --- 2.9: pin/merge/move ops + removal guard ---------------------------------
  assert.deepEqual([...PIN_PROTECTED_OPS], ["archive", "close"])

  const pinBase = [
    "# Memory: Pin",
    "",
    "## Chronos",
    "",
    "## Notes",
    "### A",
    "<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=0 pin=true -->",
    "- Gepinnt",
    "",
    "### B",
    "<!-- e: id=m-2 kind=fact saved=2025-01-02 uses=0 -->",
    "- Freiheit",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")

  // A pin op carries "because" — one line saying why this note must never be
  // tidied away — and stamps the pin on the marker.
  const pinNoBecause = applyOps(pinBase, [{ op: "pin", id: "m-2" }], "2026-03-05")
  assert.equal(pinNoBecause.applied.length, 0)
  assert.ok(pinNoBecause.warnings.some((warning) => warning.includes('"because"')))
  assert.ok(!/id=m-2[^>]*pin=true/.test(getSection(pinNoBecause.memory, "Notes")))
  const pinSet = applyOps(pinBase, [{ op: "pin", id: "m-2", because: "Weil der Nutzer es so will" }], "2026-03-05")
  assert.deepEqual(pinSet.applied, ["pin m-2"])
  assert.ok(/id=m-2[^>]*uses=0 pin=true/.test(getSection(pinSet.memory, "Notes")))

  // The removal guard: a pinned note takes no archive, no close and no drop.
  // The refusal says the note is the user's own and stays in memory.
  for (const op of [
    { op: "archive" as const, id: "m-1", reason: "veraltet" },
    { op: "drop" as const, id: "m-1", reason: "veraltet" },
    { op: "close" as const, id: "m-1", reason: "erledigt" },
  ]) {
    const guarded = applyOps(pinBase, [op], "2026-03-05")
    assert.equal(guarded.applied.length, 0, `${op.op} auf eine gepinnte Note`)
    assert.ok(guarded.warnings.some((warning) => warning.includes("gepinnt")), `${op.op}-Warnung`)
    assert.ok(getSection(guarded.memory, "Notes").includes("- Gepinnt"))
    assert.deepEqual(guarded.archiveBlocks, [])
  }
  // The guard protects the pin, not the op: an unpinned note still leaves.
  const guardFree = applyOps(pinBase, [{ op: "archive", id: "m-2", reason: "veraltet" }], "2026-03-05")
  assert.deepEqual(guardFree.applied, ["archive m-2"])
  assert.equal(guardFree.archiveBlocks.length, 1)
  assert.ok(guardFree.archiveBlocks[0]?.includes("id=m-2"))

  // A merge names each note once, joins the text into the first id, and the
  // members that leave are archived under their own ids.
  const mergeBase = pinBase
  const mergeResult = applyOps(
    mergeBase,
    [{ op: "merge", ids: ["m-2", "m-1"], text: "- Zusammen" }],
    "2026-03-05",
  )
  assert.deepEqual(mergeResult.applied, ["merge m-2 (ersetzt m-1)"])
  const mergedNotes = getSection(mergeResult.memory, "Notes")
  assert.ok(mergedNotes.includes("- Zusammen"))
  assert.ok(!mergedNotes.includes("- Gepinnt"))
  assert.ok(!mergedNotes.includes("- Freiheit"))
  assert.equal(mergeResult.archiveBlocks.length, 1)
  assert.ok(mergeResult.archiveBlocks[0]?.includes("id=m-1"))
  // The merged note takes the pin of its members: any member pinned, the
  // survivor is pinned.
  assert.ok(/id=m-2[^>]*uses=0 pin=true/.test(mergedNotes))

  // The growth rule holds for the sum of the members: a merged text longer than
  // what it replaces is refused.
  const mergeGrow = applyOps(pinBase, [{ op: "merge", ids: ["m-2", "m-1"], text: `- ${"x".repeat(32)}` }], "2026-03-05")
  assert.equal(mergeGrow.applied.length, 0)
  assert.ok(mergeGrow.warnings.some((warning) => warning.includes("Review macht Notes kürzer")))

  // A duplicated id and an unknown id each refuse the op, and nothing is applied.
  const mergeDup = applyOps(pinBase, [{ op: "merge", ids: ["m-2", "m-2"], text: "- Zusammen" }], "2026-03-05")
  assert.equal(mergeDup.applied.length, 0)
  assert.ok(mergeDup.warnings.some((warning) => warning.includes('steht zweimal in "ids"')))
  const mergeMissing = applyOps(pinBase, [{ op: "merge", ids: ["m-2", "m-9"], text: "- Zusammen" }], "2026-03-05")
  assert.equal(mergeMissing.applied.length, 0)
  assert.ok(mergeMissing.warnings.some((warning) => warning.includes('Note "m-9" nicht gefunden')))

  // A merge joins notes of one section: the sections are named in the refusal.
  const crossBase = [
    "# Memory: Cross",
    "",
    "## Chronos",
    "",
    "## Notes",
    "### A",
    "<!-- e: id=m-1 kind=fact saved=2025-01-01 uses=0 -->",
    "- In den Notes",
    "",
    "## Open items",
    "### B",
    "<!-- e: id=o-1 kind=practice saved=2025-01-02 uses=0 -->",
    "- In den offenen Punkten",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const crossMerge = applyOps(
    crossBase,
    [{ op: "merge", ids: ["m-1", "o-1"], text: "- Zusammen" }],
    "2026-03-05",
  )
  assert.equal(crossMerge.applied.length, 0)
  assert.ok(crossMerge.warnings.some((warning) => warning.includes("Notes und Open items")))

  // A move files the note under another topic; the topic rules hold, and a note
  // that already sits under the topic is refused.
  const moveResult = applyOps(pinBase, [{ op: "move", id: "m-2", topic: "Bestand" }], "2026-03-05")
  assert.deepEqual(moveResult.applied, ["move m-2 (Bestand)"])
  assert.ok(getSection(moveResult.memory, "Notes").includes("### Bestand"))
  const moveSame = applyOps(pinBase, [{ op: "move", id: "m-2", topic: "B" }], "2026-03-05")
  assert.equal(moveSame.applied.length, 0)
  assert.ok(moveSame.warnings.some((warning) => warning.includes('liegt bereits unter "B"')))
  const moveHash = applyOps(pinBase, [{ op: "move", id: "m-2", topic: "# Hack" }], "2026-03-05")
  assert.equal(moveHash.applied.length, 0)
  assert.ok(moveHash.warnings.some((warning) => warning.includes('ohne "#" Überschriftenzeichen')))

  // The grammar: merge carries ids and text, pin carries because, move carries
  // topic; each missing piece is a warning, not a broken op.
  const parsedMerge = parseOps('[{"op":"merge","ids":["m-1","m-2"],"text":"- Zusammen"}]')
  assert.deepEqual(parsedMerge.ops, [{ op: "merge", ids: ["m-1", "m-2"], text: "- Zusammen" }])
  const parsedPin = parseOps('[{"op":"pin","id":"m-1","because":"Weil"}]')
  assert.deepEqual(parsedPin.ops, [{ op: "pin", id: "m-1", because: "Weil" }])
  const parsedMove = parseOps('[{"op":"move","id":"m-1","topic":"T"}]')
  assert.deepEqual(parsedMove.ops, [{ op: "move", id: "m-1", topic: "T" }])
  assert.equal(parseOps('[{"op":"merge","text":"- Zusammen"}]').warnings.length, 1)
  assert.equal(parseOps('[{"op":"move","id":"m-1"}]').warnings.length, 1)

  // The worker prompts name the new ops at both depths, and the pin rule is
  // stated where the op is offered.
  for (const depth of ["wording", "wording+archive"] as const) {
    const prompt = reviewPrompt({ title: "R", notes: "x", openItems: "", depth })
    assert.ok(prompt.includes('"op":"merge"'), `${depth}: merge`)
    assert.ok(prompt.includes('"op":"pin"'), `${depth}: pin`)
    assert.ok(prompt.includes('"op":"move"'), `${depth}: move`)
    assert.ok(prompt.includes("gepinnte Note"), `${depth}: pin-Regel`)
  }
  const memorizeGrammar = memorizePrompt({ title: "M", conversation: "x", notes: "", openItems: "" })
  assert.ok(memorizeGrammar.includes('"op":"merge"'))
  assert.ok(memorizeGrammar.includes('"op":"pin"'))
  assert.ok(memorizeGrammar.includes('"op":"move"'))

  const fatNotes = [
    "# Memory: Fat",
    "",
    "## Chronos",
    "",
    "## Notes",
    "<!-- e: id=m-1 kind=fact saved=2020-01-01 uses=0 pin=true -->",
    "- Gepinnte Notiz die trotzdem alt und ungenutzt ist und trotzdem bleiben muss",
    "",
    "<!-- e: id=m-2 kind=practice saved=2026-03-01 uses=6 -->",
    "- Praxis die oft abgerufen wird und bleiben soll weil sie nützlich ist",
    "",
    "<!-- e: id=m-3 kind=event saved=2026-03-01 uses=5 -->",
    "- Ereignis das häufig abgerufen wird und bleiben soll weil es relevant ist",
    "",
    "<!-- e: id=m-4 kind=closed saved=2021-05-05 uses=0 -->",
    "- Erledigtes das niemand mehr abruft und deshalb zuerst ins Archiv wandert",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const budget = applyBudget(fatNotes, 40, Date.parse("2026-03-05"))
  assert.ok(budget.archived.length >= 1)
  assert.ok(getSection(budget.text, "Notes").includes("pin=true"))
  assert.ok(!getSection(budget.text, "Notes").includes("Erledigtes"))
  assert.match(budget.archived[0]?.reason ?? "", /nicht berührt seit/)

  // --- M2b: upstream DEMOTION_SCORE model (2.2) ---
  assert.deepEqual({ ...DEMOTION_SCORE }, {
    practiceWeight: 3, factWeight: 1, eventWeight: 0, doneItemWeight: 0,
    useCap: 3, recencyWeight: 2, recencyHorizonDays: 365, sizeDivisor: 50, sizeCap: 4,
  })

  // Scoring terms: kindWeight + min(useCap, log2(1+useCount)) + recencyWeight·max(0, 1−days/365)
  // − min(sizeCap, tokens/sizeDivisor). With today = 2026-03-05:
  //   m-1 fact  saved 2026-03-01 uses 0  → 1 + 0 + 2·(1−4/365) − 0.38
  //   m-2 event saved 2026-03-01 uses 5  → 0 + 2.585 + 1.978 − 0.38
  //   m-3 fact  saved 2021-05-05 uses 0  → 1 + 0 + 0 − 0.38
  // The pinned note never leaves; the lowest score leaves first.
  const scoreNotes = [
    "# Memory: Score",
    "",
    "## Chronos",
    "",
    "## Notes",
    "<!-- e: id=m-1 kind=fact saved=2026-03-01 uses=0 pin=true -->",
    "- Gepinnte Notiz",
    "",
    "<!-- e: id=m-2 kind=fact saved=2026-03-01 uses=0 -->",
    "- Junge Notiz",
    "",
    "<!-- e: id=m-3 kind=event saved=2026-03-01 uses=5 -->",
    "- Ereignis mit Nutzung",
    "",
    "<!-- e: id=m-4 kind=fact saved=2021-05-05 uses=0 -->",
    "- Alte Notiz",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  // Without a sidecar, m-2 (fact, 0 uses, saved 4 days ago) sorts below m-3
  // (event, 5 uses): the use term lifts the event above the fact. The pinned
  // note keeps 4 tokens of the total out of every clamp.
  const plainBudget = applyBudget(scoreNotes, 12, Date.parse("2026-03-05"))
  assert.deepEqual(plainBudget.archived.map((entry) => entry.id).sort(), ["m-2", "m-4"].sort())
  assert.match(plainBudget.archived[0]?.reason ?? "", /nie abgerufen/)

  // Sidecar hits raise the use count: m-2 with 3 sidecar hits scores above m-3
  // now, so m-3 leaves instead and m-2 stays.
  const usedRecord: UseRecord = { notes: { "m-2": { hits: 3, last: "2026-03-04" } }, archive: {} }
  const sidecarBudget = applyBudget(scoreNotes, 12, Date.parse("2026-03-05"), usedRecord)
  assert.deepEqual(sidecarBudget.archived.map((entry) => entry.id).sort(), ["m-3", "m-4"].sort())
  assert.ok(getSection(sidecarBudget.text, "Notes").includes("Junge Notiz"))

  // Tie-break: score asc → tokens desc → saved asc → id asc. Two equal-score
  // notes of the same kind and the same saved date (4 + 16 = 20 tokens, budget
  // 15): the larger one leaves first.
  const tieNotes = [
    "# Memory: Tie",
    "",
    "## Chronos",
    "",
    "## Notes",
    "<!-- e: id=m-1 kind=fact saved=2026-03-01 uses=0 -->",
    "- Kurze Notiz",
    "",
    "<!-- e: id=m-2 kind=fact saved=2026-03-01 uses=0 -->",
    "- Deutlich längere Notiz mit deutlich mehr Inhalt als die erste",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const tieBudget = applyBudget(tieNotes, 15, Date.parse("2026-03-05"))
  assert.equal(tieBudget.archived[0]?.id, "m-2")

  // Demotion order: notes saved today go last, even with the lowest score.
  const todayNotes = [
    "# Memory: Today",
    "",
    "## Chronos",
    "",
    "## Notes",
    "<!-- e: id=m-1 kind=fact saved=2026-03-05 uses=0 -->",
    "- Heutige Notiz die eigentlich raus müsste",
    "",
    "<!-- e: id=m-2 kind=fact saved=2026-03-01 uses=0 -->",
    "- Ältere Notiz",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  const todayBudget = applyBudget(todayNotes, 12, Date.parse("2026-03-05"))
  assert.equal(todayBudget.archived[0]?.id, "m-2")

  // Sidecar default: an absent sidecar reads as no use, never throws.
  const noSidecar = applyBudget(scoreNotes, 0, Date.parse("2026-03-05"), emptyUse())
  assert.deepEqual(noSidecar.archived.map((entry) => entry.id).sort(), ["m-2", "m-3", "m-4"].sort())

  // --- M2c: maintenance settings and budget settle (2.3) ---
  assert.equal(MEMORY_BUDGET_MIN_TOKENS, 10_000)
  assert.equal(MEMORY_BUDGET_MAX_TOKENS, 80_000)
  assert.equal(MEMORY_BUDGET_DEFAULT_TOKENS, 20_000)

  // The settings file lives under the expert's hidden `.settings/` directory,
  // never inside the memory file.
  assert.equal(
    maintenancePath(root, "billing"),
    join(expertPaths(root, "billing").dir, ".settings", "maintenance.json"),
  )

  // Read path: an absent or malformed file reads as the defaults, never throws.
  assert.deepEqual(readMaintenance(root, "ghost"), {
    schemaVersion: 1,
    memoryBudgetTokens: MEMORY_BUDGET_DEFAULT_TOKENS,
    memoryBudgetSettled: false,
    updatedAt: "",
  })

  // Write path: an out-of-range budget is refused with the exact message, and
  // a non-number is refused too.
  assert.throws(
    () => writeMaintenance(root, "billing", { memoryBudgetTokens: MEMORY_BUDGET_MIN_TOKENS - 1 }),
    /The memory budget must be between 10000 and 80000 tokens\./,
  )
  assert.throws(
    () => writeMaintenance(root, "billing", { memoryBudgetTokens: MEMORY_BUDGET_MAX_TOKENS + 1 }),
    /The memory budget must be between 10000 and 80000 tokens\./,
  )
  assert.throws(
    () => writeMaintenance(root, "billing", { memoryBudgetTokens: "30000" as unknown as number }),
    /memoryBudgetTokens must be a number/,
  )

  // Write + read round-trip; the file carries the schema and the stamp.
  writeMaintenance(root, "billing", { memoryBudgetTokens: 45_000 }, new Date("2026-03-05T10:00:00.000Z"))
  const written = readMaintenance(root, "billing")
  assert.equal(written.memoryBudgetTokens, 45_000)
  assert.equal(written.updatedAt, "2026-03-05T10:00:00.000Z")
  const settingsFile = JSON.parse(await readFile(maintenancePath(root, "billing"), "utf8"))
  assert.equal(settingsFile.schemaVersion, 1)
  assert.equal(settingsFile.memoryBudgetTokens, 45_000)

  // Read path clamps silently: a hand-edited file outside the range still yields
  // a usable budget.
  await writeFile(
    maintenancePath(root, "billing"),
    JSON.stringify({ schemaVersion: 1, memoryBudgetTokens: 999_999, memoryBudgetSettled: true }),
  )
  assert.equal(readMaintenance(root, "billing").memoryBudgetTokens, MEMORY_BUDGET_MAX_TOKENS)
  await writeFile(
    maintenancePath(root, "billing"),
    JSON.stringify({ schemaVersion: 1, memoryBudgetTokens: 5 }),
  )
  assert.equal(readMaintenance(root, "billing").memoryBudgetTokens, MEMORY_BUDGET_MIN_TOKENS)

  // Settle: the first read of an unsettled expert's budget raises it to its own
  // size plus a quarter (at least the default, at most the ceiling), and the
  // settings file records the flag and the move — the memory file is never
  // touched.
  await createExpert(root, { title: "Settle Big", name: "settlebig" })
  const bigNote = "- ".repeat(1) + "x".repeat(40_000 - 2)
  const bigMemory = [
    "# Memory: Settle Big",
    "",
    "## Chronos",
    "",
    "## Notes",
    "<!-- e: id=m-1 kind=fact saved=2026-01-01 uses=0 -->",
    bigNote,
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
  await writeFile(expertPaths(root, "settlebig").memory, bigMemory)
  const bigSize = memoryStats(bigMemory).tokens
  const bigTo = Math.min(
    MEMORY_BUDGET_MAX_TOKENS,
    Math.max(MEMORY_BUDGET_MIN_TOKENS, Math.max(MEMORY_BUDGET_DEFAULT_TOKENS, Math.ceil((bigSize * 1.25) / 1000) * 1000)),
  )
  const bigSettlement = settleBudget(root, "settlebig", options)
  assert.deepEqual(bigSettlement, { settled: bigTo !== options.memoryBudgetTokens, from: options.memoryBudgetTokens, to: bigTo })
  assert.equal(readMaintenance(root, "settlebig").memoryBudgetSettled, true)
  assert.equal(readMaintenance(root, "settlebig").memoryBudgetTokens, bigTo)
  if (bigTo !== options.memoryBudgetTokens) {
    assert.equal(readMaintenance(root, "settlebig").memoryBudgetSettledTo, bigTo)
  }
  assert.equal(await readFile(expertPaths(root, "settlebig").memory, "utf8"), bigMemory)

  // The question is asked exactly once: a second settle changes nothing.
  const secondSettlement = settleBudget(root, "settlebig", options)
  assert.deepEqual(secondSettlement, { settled: false, from: bigTo, to: bigTo })

  // An expert whose budget is not the default keeps what it has: the settle
  // records the flag and the budget, and never recomputes.
  const keptOptions = readOptions({ root, memoryBudgetTokens: 30_000, defaultModel: "openai/gpt-5" })
  await createExpert(root, { title: "Settle Kept", name: "settlekept" })
  await writeFile(expertPaths(root, "settlekept").memory, bigMemory)
  const keptSettlement = settleBudget(root, "settlekept", keptOptions)
  assert.deepEqual(keptSettlement, { settled: false, from: 30_000, to: 30_000 })
  assert.equal(readMaintenance(root, "settlekept").memoryBudgetTokens, 30_000)
  assert.equal(readMaintenance(root, "settlekept").memoryBudgetSettled, true)

  // The accessor consumers use: the settled file wins when it exists, otherwise
  // the configured option.
  assert.equal(effectiveBudgetTokens(root, "settlebig", options), bigTo)
  assert.equal(effectiveBudgetTokens(root, "ghost", options), MEMORY_BUDGET_DEFAULT_TOKENS)

  const badOps = parseOps("kein json hier")
  assert.equal(badOps.ops.length, 0)
  assert.equal(parseOps('[{"op":"nonsense"}]').warnings.length, 1)
  const remembered = parseRemember("## Zusammenfassung\nFoo\n\n## Merken (wörtlich)\n- Bar")
  assert.equal(remembered.summary, "Foo")
  assert.deepEqual(remembered.statements, ["Bar"])

  // --- M3: remember → proposal → apply (und Staleness) ---
  const fixedNow = () => new Date("2026-03-05T10:00:00.000Z")
  const baseDeps = (generate: LifecycleDeps["generate"], extra: Partial<LifecycleDeps> = {}): LifecycleDeps => ({
    root,
    options,
    generate,
    now: fixedNow,
    ...extra,
  })
  const fakeRemember: LifecycleDeps["generate"] = async () => ({
    text: ["## Zusammenfassung", "Kunde will SAP-Mahnung nach 30 Tagen.", "", "## Merken (wörtlich)", "- Mahnung nach 30 Tagen."].join("\n"),
  })

  await createExpert(root, { title: "Learn", name: "learn" })
  const learnDeps = baseDeps(fakeRemember)
  const rememberOutcome = await remember({ deps: learnDeps, name: "learn", transcript: "NUTZER: bitte merken: Mahnung nach 30 Tagen." })
  assert.match(rememberOutcome.proposalId, /^remember-learn-/)
  assert.equal((await proposalsFor(learnDeps)).length, 1)

  const applied = await applyProposal(learnDeps, rememberOutcome.proposalId)
  assert.equal(applied.action, "remember")
  const learnMemory = await readFile(expertPaths(root, "learn").memory, "utf8")
  assert.match(learnMemory, /Sitzung vom 2026-03-05/)
  assert.match(learnMemory, /\*\*Merken:\*\*/)
  assert.equal(parseWaiting(learnMemory).length, 1)
  assert.match(await readFile(expertPaths(root, "learn").events, "utf8"), /type=apply:remember/)
  assert.equal((await proposalsFor(learnDeps)).length, 0)

  const learnBefore = await readFile(expertPaths(root, "learn").memory, "utf8")
  const staleProposal = await remember({ deps: learnDeps, name: "learn", transcript: "Noch etwas." })
  await writeFile(expertPaths(root, "learn").memory, `${learnBefore}\n<!-- manuell -->\n`)
  let staleError: unknown
  try {
    await applyProposal(learnDeps, staleProposal.proposalId)
  } catch (error) {
    staleError = error
  }
  assert.ok(staleError instanceof ExpertError && staleError.code === "stale")
  await writeFile(expertPaths(root, "learn").memory, learnBefore)
  await rejectProposal(learnDeps, staleProposal.proposalId)
  assert.equal((await proposalsFor(learnDeps)).length, 0)

  // --- M3: Waiting-Limit ---
  await createExpert(root, { title: "Busy", name: "busy" })
  await writeFile(expertPaths(root, "busy").memory, addWaitingConversation(emptyMemory("Busy"), "Sitzung 1", "Text"))
  const busyDeps = baseDeps(fakeRemember, { options: readOptions({ root, waitingLimit: 1 }) })
  let limitError: unknown
  try {
    await remember({ deps: busyDeps, name: "busy", transcript: "x" })
  } catch (error) {
    limitError = error
  }
  assert.ok(limitError instanceof ExpertError && limitError.code === "limit")

  // --- M3: memorize → Notes + Leerlauf ---
  await createExpert(root, { title: "Mem", name: "mem" })
  await writeFile(
    expertPaths(root, "mem").memory,
    addWaitingConversation(emptyMemory("Mem"), "Sitzung vom 2026-03-01", "Kunde will Mahnung nach 30 Tagen."),
  )
  const fakeMemorize: LifecycleDeps["generate"] = async () => ({
    text: '```json\n[{"op":"add","topic":"Mahnwesen","text":"- Mahnung nach 30 Tagen","kind":"practice"}]\n```',
  })
  const memDeps = baseDeps(fakeMemorize)
  const memorizeOutcome = await memorize({ deps: memDeps, name: "mem" })
  assert.equal(memorizeOutcome.conversations, 1)
  assert.equal(memorizeOutcome.applied.length, 1)
  await applyProposal(memDeps, memorizeOutcome.proposalId)
  const memMemory = await readFile(expertPaths(root, "mem").memory, "utf8")
  assert.ok(getSection(memMemory, "Notes").includes("Mahnung nach 30 Tagen"))
  assert.equal(parseWaiting(memMemory).length, 0)

  // --- M3: review (wording) ---
  await createExpert(root, { title: "Rev", name: "rev" })
  await writeFile(
    expertPaths(root, "rev").memory,
    [
      "# Memory: Rev",
      "",
      "## Chronos",
      "",
      "## Notes",
      "### A",
      "<!-- e: id=m-1 kind=fact saved=2026-01-01 uses=0 -->",
      "- Das ist ein sehr langer Notiztext der gekürzt werden soll",
      "",
      "## Open items",
      "",
      "## Waiting conversations",
      "",
    ].join("\n"),
  )
  const fakeReview: LifecycleDeps["generate"] = async () => ({ text: '[{"op":"update","id":"m-1","text":"- Kurz"}]' })
  const revDeps = baseDeps(fakeReview)
  const reviewOutcome = await review({ deps: revDeps, name: "rev", depth: "wording" })
  assert.deepEqual(reviewOutcome.applied, ["update m-1"])
  await applyProposal(revDeps, reviewOutcome.proposalId)
  const revMemory = await readFile(expertPaths(root, "rev").memory, "utf8")
  assert.ok(getSection(revMemory, "Notes").includes("- Kurz"))
  assert.ok(!getSection(revMemory, "Notes").includes("sehr langer"))

  // --- M4: undo rolls the archive back (2.5) ---
  await createExpert(root, { title: "Undo", name: "undotech" })
  await writeFile(
    expertPaths(root, "undotech").memory,
    [
      "# Memory: Undo",
      "",
      "## Chronos",
      "",
      "## Notes",
      "<!-- e: id=m-1 kind=fact saved=2026-01-01 uses=0 -->",
      "- Bestand der ins Archiv soll",
      "",
      "## Open items",
      "",
      "## Waiting conversations",
      "",
    ].join("\n"),
  )
  // The archive already holds earlier blocks: an undo only ever takes back the
  // lines the undone proposal added, never anything older.
  const earlierArchive = [
    "# Archive",
    "",
    "## 2026-01-01 — alte Geschichte",
    "",
    "- Erster Bestand",
    "",
    "## 2026-02-01 — zweite Geschichte",
    "",
    "- Zweiter Bestand",
    "",
  ].join("\n")
  await writeFile(expertPaths(root, "undotech").archive, earlierArchive)

  const fakeUndoReview: LifecycleDeps["generate"] = async () => ({
    text: '[{"op":"drop","id":"m-1","reason":"veraltet"}]',
  })
  const undotechDeps = baseDeps(fakeUndoReview)
  const undoReview = await review({ deps: undotechDeps, name: "undotech", depth: "wording+archive" })
  const undoApplied = await applyProposal(undotechDeps, undoReview.proposalId)
  assert.equal(undoApplied.archivedBlocks, 1)
  const undotechMemory = await readFile(expertPaths(root, "undotech").memory, "utf8")
  assert.ok(!getSection(undotechMemory, "Notes").includes("ins Archiv"))
  const undotechArchive = await readFile(expertPaths(root, "undotech").archive, "utf8")
  assert.match(undotechArchive, /veraltet/)

  // An undo rolls the archive back: the lines the proposal added are removed,
  // the earlier blocks stay.
  const undoOutcome = await undo(undotechDeps, "undotech")
  assert.equal(undoOutcome.restored, true)
  assert.equal(undoOutcome.archiveBlocks, 1)
  const undotechArchiveAfter = await readFile(expertPaths(root, "undotech").archive, "utf8")
  assert.ok(!undotechArchiveAfter.includes("veraltet"))
  assert.match(undotechArchiveAfter, /alte Geschichte/)
  assert.match(undotechArchiveAfter, /zweite Geschichte/)
  const undotechMemoryAfter = await readFile(expertPaths(root, "undotech").memory, "utf8")
  assert.ok(getSection(undotechMemoryAfter, "Notes").includes("ins Archiv"))

  // The snapshot is consumed: a second undo finds nothing to roll back.
  let secondUndoError: unknown
  try {
    await undo(undotechDeps, "undotech")
  } catch (error) {
    secondUndoError = error
  }
  assert.ok(secondUndoError instanceof ExpertError && secondUndoError.code === "not-found")

  // removeArchiveBlocks takes back exactly the lines it is given, and nothing
  // else: a block that is not in the file leaves the file untouched.
  const probeArchive = join(root, "probe-archive.md")
  const threeBlocks = [
    "## 2026-01-01 — erste",
    "",
    "- Erster Bestand",
    "",
    "## 2026-02-01 — zweite",
    "",
    "- Zweiter Bestand",
    "",
    "## 2026-03-01 — dritte",
    "",
    "- Dritter Bestand",
    "",
  ].join("\n")
  await writeFile(probeArchive, threeBlocks)
  assert.equal(
    await removeArchiveBlocks(probeArchive, ["## 2026-02-01 — zweite\n\n- Zweiter Bestand"]),
    1,
  )
  const probeAfter = await readFile(probeArchive, "utf8")
  assert.ok(!probeAfter.includes("Zweiter Bestand"))
  assert.ok(probeAfter.includes("Erster Bestand"))
  assert.ok(probeAfter.includes("Dritter Bestand"))
  assert.equal(await removeArchiveBlocks(probeArchive, ["## 2020-01-01 — gelöscht"]), 0)
  assert.equal(await readFile(probeArchive, "utf8"), probeAfter)

  // --- 2.7: two-stage remember (Teile, Density-Ziele, Notzes-Zäunung) ---
  assert.equal(REMEMBER_TAIL_SHARE, 0.3)
  assert.equal(REMEMBER_MARGIN_SHARE, 0.1)
  assert.equal(REMEMBER_PART_NOTE_CEILING_TOKENS, 1_500)
  assert.equal(REMEMBER_PART_PARALLELISM, 3)
  assert.equal(REMEMBER_CEILING_STEP_TOKENS, 250)
  assert.equal(REMEMBER_SPLIT_DEPTH, 2)

  assert.deepEqual(baseDensityTarget("compact"), { max: 200 })
  assert.deepEqual(baseDensityTarget("standard"), { min: 200, max: 500 })
  assert.deepEqual(baseDensityTarget("rich"), { min: 500, max: 900 })

  assert.deepEqual(effectiveDensityTarget("standard", 375).targetTokens, { max: 120 })
  assert.equal(effectiveDensityTarget("standard", 375).shortSessionMode, "very-short")
  assert.deepEqual(effectiveDensityTarget("standard", 376).targetTokens, { max: 180 })
  assert.equal(effectiveDensityTarget("standard", 376).shortSessionMode, "short")
  assert.deepEqual(effectiveDensityTarget("standard", 750).targetTokens, { max: 180 })
  assert.deepEqual(effectiveDensityTarget("standard", 751).targetTokens, { min: 200, max: 500 })
  assert.equal(effectiveDensityTarget("standard", 751).shortSessionMode, "none")

  // The target grows with the parts read, and never past twice the base.
  assert.deepEqual(rememberPartsTargetTokens("standard", 1), { min: 200, max: 500 })
  assert.deepEqual(rememberPartsTargetTokens("standard", 2), { min: 200, max: 750 })
  assert.deepEqual(rememberPartsTargetTokens("standard", 3), { min: 200, max: 1_000 })
  assert.deepEqual(rememberPartsTargetTokens("standard", 10), { min: 200, max: 1_000 })
  assert.deepEqual(rememberPartsTargetTokens("compact", 4), { max: 400 })
  assert.deepEqual(rememberPartsTargetTokens("rich", 2), { min: 500, max: 1_150 })

  const twoStageContext = { title: "Billing", density: "standard" as const, memory: "", steering: undefined }
  const twoStageItem = (role: "user" | "assistant", text: string): RememberItem => ({ role, text })
  // "NUTZER: " + 40 x = 47 Zeichen → 12 Tokens, +2; "ASSISTENT: " + 40 = 52 → 13, +2.
  const twoStageUnits = unitsOf([
    twoStageItem("user", "x".repeat(40)),
    twoStageItem("assistant", "x".repeat(40)),
    twoStageItem("user", "x".repeat(40)),
    twoStageItem("assistant", "x".repeat(40)),
  ])
  assert.equal(twoStageUnits.length, 4)
  assert.ok(twoStageUnits.every((unit) => unit.items.length === 1))
  assert.equal(twoStageUnits[0]?.tokens, 14)
  assert.equal(twoStageUnits[1]?.tokens, 15)
  assert.equal(twoStageUnits[0]?.startsTurn, true)
  assert.equal(twoStageUnits[1]?.startsTurn, false)

  // Eine Turn, die passt, bleibt ganz; eine turn, die nicht mehr passt, beginnt ein neues Teil.
  const twoStagePacked = packParts(twoStageUnits, 30)
  assert.equal(twoStagePacked.length, 2)
  assert.equal(twoStagePacked[0]?.items.length, 2)
  assert.equal(twoStagePacked[1]?.items.length, 2)

  // pickTail: die neuesten Einheiten, die passen, ohne eine Einheit zu teilen.
  assert.equal(pickTail(twoStageUnits, 20), 3)
  assert.equal(pickTail(twoStageUnits, 100), 0)
  assert.equal(pickTail(twoStageUnits, 0), 4)

  assert.deepEqual(splitTextAtParagraphs("kurz", 10), ["kurz"])
  assert.deepEqual(splitTextAtParagraphs("aaa\n\n" + "b".repeat(25) + "\n\nccc", 10), [
    "aaa",
    "b".repeat(10),
    "b".repeat(10),
    "b".repeat(5) + "\n\nccc",
  ])

  const twoStageStretch = { items: [twoStageItem("user", "a".repeat(800)), twoStageItem("assistant", "b".repeat(800))] }
  const twoStageHalves = splitRememberStretch(twoStageStretch)
  assert.ok(twoStageHalves)
  assert.equal(twoStageHalves![0]!.items.length, 1)
  assert.equal(twoStageHalves![1]!.items.length, 1)
  assert.equal(twoStageHalves![0]!.items[0]!.text, "a".repeat(800))
  assert.equal(twoStageHalves![1]!.items[0]!.text, "b".repeat(800))
  assert.equal(splitRememberStretch({ items: [twoStageItem("user", "hi")] }), null)

  assert.equal(countPartNoteMustKeeps('MUST-KEEP:\n- "merke das": die Regel X\nFACTS:\n- y'), 1)
  assert.equal(countPartNoteMustKeeps("MUST-KEEP:\nNone.\nFACTS:\n- y"), 0)
  assert.equal(countPartNoteMustKeeps("keine Sektion"), 0)
  assert.equal(countBodyMustKeeps("- die must-keep Regel\nmust-keep erneut"), 2)

  const twoStageNote = 'MUST-KEEP:\n- "merke das": die Regel X ist wichtig\nFACTS:\n- y'
  assert.deepEqual(missingKeepRequests([twoStageNote], "## Zusammenfassung\nKurztext"), ['- "merke das": die Regel X ist wichtig'])
  assert.deepEqual(missingKeepRequests([twoStageNote], '- "merke das": die Regel X ist wichtig'), [])

  // Stage A: die Maschine-Kontrakt-Labels bleiben englisch, die Anweisungen deutsch.
  const twoStagePartPrompt = rememberPartPrompt({
    context: twoStageContext,
    items: [twoStageItem("user", "bitte merken: X")],
    partNumber: 2,
    partCount: 3,
  })
  assert.ok(twoStagePartPrompt.includes("MUST-KEEP:"))
  assert.ok(twoStagePartPrompt.includes("FACTS:"))
  assert.ok(twoStagePartPrompt.includes("DECISIONS AND CORRECTIONS:"))
  assert.ok(twoStagePartPrompt.includes("PRODUCED:"))
  assert.ok(twoStagePartPrompt.includes("OPEN THREADS:"))
  assert.ok(twoStagePartPrompt.includes("ARC:"))
  assert.ok(twoStagePartPrompt.includes("OPEN AT THE END OF THIS PART:"))
  assert.ok(twoStagePartPrompt.includes("Teil 2 von 3"))
  assert.ok(twoStagePartPrompt.includes("bitte merken: X"))
  assert.ok(twoStagePartPrompt.includes(String(REMEMBER_PART_NOTE_CEILING_TOKENS)))

  const twoStageFinal = rememberFinalPrompt({
    context: twoStageContext,
    notes: ['MUST-KEEP:\n- "merke das": die Regel X ist wichtig'],
    parts: [{ items: [twoStageItem("user", "a")] }],
    tail: { items: [twoStageItem("assistant", "b")] },
    readCount: 2,
  })
  assert.ok(
    twoStageFinal.prompt.includes(
      "Must-keep material survives every density budget, including short-session caps: shed other material first, and exceed the target slightly rather than drop it.",
    ),
  )
  assert.ok(twoStageFinal.prompt.includes("## Zusammenfassung"))
  assert.ok(twoStageFinal.prompt.includes("## Merken"))

  const twoStageShorten = rememberPartShortenPrompt(twoStagePartPrompt, 2_000)
  assert.ok(twoStageShorten.startsWith(twoStagePartPrompt.trimEnd()))
  assert.ok(twoStageShorten.includes("2000"))
  assert.ok(twoStageShorten.includes(String(REMEMBER_PART_NOTE_CEILING_TOKENS)))

  const twoStageHigh = withHighLevelLines(twoStagePartPrompt)
  assert.ok(twoStageHigh.startsWith(twoStagePartPrompt.trimEnd()))
  assert.ok(twoStageHigh.includes("## auf hoher Ebene lesen"))

  // Der Plan: Tail-Kappe, Margin und die Acht-Runden-Schleife.
  const twoStagePlanItems = Array.from({ length: 6 }, (_, index) =>
    twoStageItem(index % 2 === 0 ? "user" : "assistant", "x".repeat(40 * (index + 1))),
  )
  const twoStageEmptyOverhead =
    estimateTokens(rememberPartPrompt({ context: twoStageContext, items: [], partNumber: 1, partCount: 1 })) +
    REMEMBER_PART_NOTE_CEILING_TOKENS

  // Ein Gespräch, das ganz in die Tail-Kappe passt, lässt kein Teil übrig:
  // die Single-Pass-Runde hat es schon gelesen, der Plan weigert sich.
  let twoStageSwallowed: unknown
  try {
    planRememberParts(twoStageContext, twoStagePlanItems, 20_000)
  } catch (error) {
    twoStageSwallowed = error
  }
  assert.ok(twoStageSwallowed instanceof RememberTooLargeError)
  assert.ok((twoStageSwallowed as Error).message.includes("zu lang"))

  // Eine Tail-Kappe, die die neueste Einheit ganz aufnimmt, schneidet davor:
  // die Teile tragen den Rest, die Kappe den Schluss.
  const twoStageCapped = planRememberParts(twoStageContext, twoStagePlanItems, 20_000, { maxTailTokens: 70 })
  assert.equal(twoStageCapped.budget, 20_000)
  assert.equal(twoStageCapped.parts.length, 1)
  assert.equal(twoStageCapped.parts[0]!.items.length, 5)
  assert.equal(twoStageCapped.tail.items.length, 1)
  assert.equal(twoStageCapped.tailTokens, 65)
  assert.equal(twoStageCapped.readCount, 2)
  assert.equal(twoStageCapped.partContentTokens, 20_000 - twoStageEmptyOverhead)
  assert.ok(twoStageCapped.tailTokens <= 70)

  // Eine Kappe unter der letzten Einheit: die Tail bleibt leer, alles wird als
  // ein Teil gelesen.
  const twoStageZeroTail = planRememberParts(twoStageContext, twoStagePlanItems, 20_000, { maxTailTokens: 40 })
  assert.equal(twoStageZeroTail.tail.items.length, 0)
  assert.equal(twoStageZeroTail.tailTokens, 0)
  assert.equal(twoStageZeroTail.parts.length, 1)
  assert.equal(twoStageZeroTail.parts[0]!.items.length, 6)
  assert.equal(twoStageZeroTail.readCount, 1)

  // Die Retry-Grenzen: eine Asked-Größe, die das ganze Gespräch nicht hält,
  // halbiert es; die Teile folgen der Asked-Größe, die Kappe den Rest.
  const twoStageHalved = planRememberParts(twoStageContext, twoStagePlanItems, 20_000, {
    maxPartTokens: 60,
    maxTailTokens: 50,
  })
  assert.equal(twoStageHalved.parts.length, 2)
  assert.equal(twoStageHalved.parts[0]!.items.length, 4)
  assert.equal(twoStageHalved.parts[1]!.items.length, 2)
  assert.equal(twoStageHalved.tail.items.length, 0)
  assert.equal(twoStageHalved.tailTokens, 0)
  assert.equal(twoStageHalved.readCount, 2)

  // Ein Budget, das nicht einmal die Teile und die Marge trägt, weigert sich.
  let twoStageTooLarge: unknown
  try {
    planRememberParts(twoStageContext, twoStagePlanItems, 1_100)
  } catch (error) {
    twoStageTooLarge = error
  }
  assert.ok(twoStageTooLarge instanceof RememberTooLargeError)
  assert.ok((twoStageTooLarge as Error).message.includes("zu lang"))

  // Der Trigger: ein Transkript, das den Budget-Token übersteigt, wird in Teilen
  // gelesen. Ein explizit gesetztes Budget (die Untergrenze) bleibt erhalten, also
  // liegt die Kappe unter der Transcriptgröße und die zweistufige Runde beginnt.
  await createExpert(root, { title: "Long", name: "long" })
  const longOptions = readOptions({ root, memoryBudgetTokens: MEMORY_BUDGET_MIN_TOKENS, defaultModel: "openai/gpt-5" })
  const longPrompts: string[] = []
  const twoStageRemember: LifecycleDeps["generate"] = async (input) => {
    longPrompts.push(input.prompt)
    if (input.prompt.includes("## Was notiert werden soll, in dieser Reihenfolge")) {
      // Stage A: the note this part earns.
      return { text: "## Zusammenfassung\nTeil A gelesen.\n\n## Merken (wörtlich)\n- Regel Y." }
    }
    // Stage B: the final entry, assembled from the notes.
    return { text: "## Zusammenfassung\nLang.\n\n## Merken (wörtlich)\n- Regel Y." }
  }
  const longDeps = baseDeps(twoStageRemember, { options: longOptions })
  const longTranscript = `NUTZER: ${"x".repeat(41_000)}`
  const longOutcome = await remember({ deps: longDeps, name: "long", transcript: longTranscript })
  assert.ok(estimateTokens(longTranscript) > effectiveBudgetTokens(root, "long", longOptions))
  // Two stages, in order: a part prompt first, the final prompt last, and the
  // final prompt carries the notes the parts wrote.
  assert.ok(longPrompts.length >= 2)
  assert.ok(longPrompts[0]!.includes("Teil 1 von"))
  const finalPrompt = longPrompts[longPrompts.length - 1]!
  assert.ok(finalPrompt.includes("## Notizen zu den früheren Teilen des Gesprächs"))
  assert.ok(finalPrompt.includes("Teil A gelesen."))
  assert.equal(longOutcome.statements.length, 1)
  assert.equal(longOutcome.statements[0], "Regel Y.")
  const appliedLong = await applyProposal(longDeps, longOutcome.proposalId)
  assert.equal(appliedLong.action, "remember")
  const longMemoryAfter = await readFile(expertPaths(root, "long").memory, "utf8")
  assert.ok(longMemoryAfter.includes("Regel Y"))

  const trash = await removeExpert(root, "billing")
  assert.match(trash, /\.trash\/billing-/)
  assert.ok(!(await listExperts(root)).some((expert) => expert.name === "billing"))

  let missing = false
  try {
    await getExpert(root, "billing")
  } catch {
    missing = true
  }
  assert.ok(missing)

  console.log("smoke ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
