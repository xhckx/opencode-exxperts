import { toModelRef } from "../consult.js"
import { fingerprint } from "../../storage/events.js"
import {
  addChronosEntry,
  getSection,
  parseWaiting,
  setSection,
} from "../../storage/memory.js"
import { ExpertError } from "../../storage/paths.js"
import { readUse } from "../../storage/use.js"
import { effectiveBudgetTokens } from "../../storage/maintenance.js"
import { memorizePrompt, parseOps } from "../../prompts/worker.js"
import { applyBudget } from "../budget.js"
import { applyOps } from "./ops.js"
import { loadExpert, nowDate, saveProposal, type LifecycleDeps } from "./shared.js"

/** Worker calls per memorize run; older conversations stay queued. */
const MAX_CONVERSATIONS = 10

export interface MemorizeOutcome {
  proposalId: string
  name: string
  title: string
  conversations: number
  remaining: number
  applied: string[]
  warnings: string[]
  archived: number
  tokens: number
}

function waitingBody(blocks: readonly { title: string; body: string }[]): string {
  return blocks.map((block) => [`### ${block.title}`, block.body].filter(Boolean).join("\n")).join("\n\n")
}

/**
 * Condenses Waiting Conversations into Notes (ops), clamps the budget by
 * archiving, and proposes the resulting `memory.md` + `archive.md` append.
 */
export async function memorize(input: { deps: LifecycleDeps; name: string }): Promise<MemorizeOutcome> {
  const { deps } = input
  const { detail, memory } = await loadExpert(deps.root, input.name)

  const waiting = parseWaiting(memory)
  if (waiting.length === 0) {
    throw new ExpertError(
      "not-found",
      `Keine Waiting Conversations bei "${detail.name}". Führe zuerst /expert remember ${detail.name} aus.`,
    )
  }

  const processed = waiting.slice(0, MAX_CONVERSATIONS)
  const rest = waiting.slice(MAX_CONVERSATIONS)
  const date = nowDate(deps)
  const model = toModelRef(deps.sessionModel)

  let working = memory
  const applied: string[] = []
  const warnings: string[] = []
  const archiveBlocks: string[] = []

  for (const conversation of processed) {
    const answer = await deps.generate({
      prompt: memorizePrompt({
        title: detail.title,
        conversation: [`### ${conversation.title}`, conversation.body].filter(Boolean).join("\n"),
        notes: getSection(working, "Notes"),
        openItems: getSection(working, "Open items"),
      }),
      ...(model ? { model } : {}),
    })
    const parsed = parseOps(answer.text)
    warnings.push(...parsed.warnings)
    if (parsed.ops.length === 0) {
      warnings.push(`Conversation „${conversation.title}": keine verwertbaren Ops.`)
      continue
    }
    const result = applyOps(working, parsed.ops, date)
    working = result.memory
    applied.push(...result.applied.map((line) => `${conversation.title}: ${line}`))
    warnings.push(...result.warnings)
    archiveBlocks.push(...result.archiveBlocks)
  }

  const budget = applyBudget(
    working,
    effectiveBudgetTokens(deps.root, input.name, deps.options),
    (deps.now ?? (() => new Date()))().getTime(),
    readUse(deps.root, input.name),
  )
  working = budget.text
  for (const entry of budget.archived) archiveBlocks.push(entry.block)

  working = setSection(working, "Waiting conversations", waitingBody(rest))
  working = addChronosEntry(
    working,
    `${date} — ${processed.length} Waiting Conversation(s) verdichtet (${applied.length} Ops, ${budget.archived.length} archiviert)`,
  )

  const summary = [
    `${processed.length} Conversation(s) verdichtet.`,
    applied.length > 0 ? `Ops: ${applied.slice(0, 8).join("; ")}${applied.length > 8 ? " …" : ""}` : "Ops: keine",
    archiveBlocks.length > 0 ? `Archiv: ${archiveBlocks.length} Einträge` : "Archiv: unverändert",
    rest.length > 0 ? `${rest.length} Conversation(s) bleiben offen` : "",
  ]
    .filter(Boolean)
    .join(" · ")

  const record = await saveProposal(deps, {
    action: "memorize",
    name: detail.name,
    summary,
    memory: working,
    archiveAppend: archiveBlocks.join("\n\n"),
    baseFingerprint: fingerprint(memory),
  })

  return {
    proposalId: record.id,
    name: detail.name,
    title: detail.title,
    conversations: processed.length,
    remaining: rest.length,
    applied,
    warnings,
    archived: archiveBlocks.length,
    tokens: budget.tokens,
  }
}
