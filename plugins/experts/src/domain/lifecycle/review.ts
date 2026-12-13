import { toModelRef } from "../consult.js"
import { fingerprint } from "../../storage/events.js"
import { getSection } from "../../storage/memory.js"
import { ExpertError } from "../../storage/paths.js"
import { parseOps, reviewPrompt, type WorkerOp } from "../../prompts/worker.js"
import { applyOps } from "./ops.js"
import { loadExpert, saveProposal, type LifecycleDeps } from "./shared.js"

export type ReviewDepth = "wording" | "wording+archive"

export interface ReviewOutcome {
  proposalId: string
  name: string
  title: string
  depth: ReviewDepth
  applied: string[]
  warnings: string[]
  archived: number
}

function isArchiveOp(op: WorkerOp): boolean {
  return op.op === "drop" || op.op === "archive"
}

/** Rewords and tidies Notes/Open items. Never deletes; text grows only within the 12-character slack. */
export async function review(input: {
  deps: LifecycleDeps
  name: string
  depth: ReviewDepth
}): Promise<ReviewOutcome> {
  const { deps } = input
  const { detail, memory } = await loadExpert(deps.root, input.name)

  const notes = getSection(memory, "Notes")
  const openItems = getSection(memory, "Open items")
  if (!notes.trim() && !openItems.trim()) {
    throw new ExpertError("not-found", `Keine Notes bei "${detail.name}" zum Reviewen.`)
  }

  const model = toModelRef(deps.sessionModel)
  const answer = await deps.generate({
    prompt: reviewPrompt({ title: detail.title, notes, openItems, depth: input.depth }),
    ...(model ? { model } : {}),
  })

  const parsed = parseOps(answer.text)
  const warnings = [...parsed.warnings]
  const ops = parsed.ops.filter((op) => {
    if (input.depth === "wording" && isArchiveOp(op)) {
      warnings.push(`archive in Tiefe "wording" nicht erlaubt: ${op.id ?? "?"} ignoriert.`)
      return false
    }
    return true
  })

  const date = new Date().toISOString().slice(0, 10)
  const result = applyOps(memory, ops, date)
  warnings.push(...result.warnings)

  const summary = [
    `Review (${input.depth}).`,
    result.applied.length > 0 ? `Ops: ${result.applied.slice(0, 8).join("; ")}${result.applied.length > 8 ? " …" : ""}` : "Ops: keine",
    result.archiveBlocks.length > 0 ? `Archiv: ${result.archiveBlocks.length} Einträge` : "Archiv: unverändert",
    warnings.length > 0 ? `Hinweise: ${warnings.slice(0, 3).join("; ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ")

  const record = await saveProposal(deps, {
    action: "review",
    name: detail.name,
    summary,
    memory: result.memory,
    archiveAppend: result.archiveBlocks.join("\n\n"),
    baseFingerprint: fingerprint(memory),
    depth: input.depth,
  })

  return {
    proposalId: record.id,
    name: detail.name,
    title: detail.title,
    depth: input.depth,
    applied: result.applied,
    warnings,
    archived: result.archiveBlocks.length,
  }
}
