import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { createExpert, getExpert, listExperts, removeExpert, updateExpert } from "../src/domain/registry.js"
import { expertPaths, deriveName, ExpertError } from "../src/storage/paths.js"
import { parseExpertDocument } from "../src/storage/expert.js"
import { memoryStats, splitMemory } from "../src/storage/memory.js"
import { parseArguments } from "../src/integration/commands.js"
import { extractDate, normalizeText, recallText } from "../src/domain/recall.js"
import { rewriteExpertMentions } from "../src/integration/prompt-hook.js"
import { consultExpert, formatModelRef, parseModelRef } from "../src/domain/consult.js"
import { readOptions } from "../src/options.js"
import { redactSecrets } from "../src/redaction.js"
import { appendEvent, fingerprint } from "../src/storage/events.js"
import { addWaitingConversation, clearWaiting, emptyMemory, getSection, parseNotes, parseWaiting, renderNotes } from "../src/storage/memory.js"
import { applyBudget } from "../src/domain/budget.js"
import { applyOps } from "../src/domain/lifecycle/ops.js"
import { applyProposal, proposalsFor, rejectProposal, type LifecycleDeps } from "../src/domain/lifecycle/shared.js"
import { remember } from "../src/domain/lifecycle/remember.js"
import { memorize } from "../src/domain/lifecycle/memorize.js"
import { review } from "../src/domain/lifecycle/review.js"
import { parseOps, parseRemember } from "../src/prompts/worker.js"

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
  assert.ok(opsGrow.warnings.some((warning) => warning.includes("wachsen")))
  assert.ok(getSection(opsGrow.memory, "Notes").includes("- Kurz"))
  const opsDrop = applyOps(opsGrow.memory, [{ op: "drop", id: "m-1", reason: "veraltet" }], "2026-03-05")
  assert.equal(parseNotes(getSection(opsDrop.memory, "Notes")).length, 0)
  assert.equal(opsDrop.archiveBlocks.length, 1)
  assert.match(opsDrop.archiveBlocks[0] ?? "", /veraltet/)
  const opsAdd = applyOps(opsGrow.memory, [{ op: "add", topic: "Neu", text: "- Neue Note", kind: "practice" }], "2026-03-05")
  assert.equal(parseNotes(getSection(opsAdd.memory, "Notes")).length, 2)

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
