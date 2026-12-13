import { redactSecrets } from "../../redaction.js"
import { memoryStats, addChronosEntry, addWaitingConversation } from "../../storage/memory.js"
import { ExpertError } from "../../storage/paths.js"
import { parseRemember, rememberPrompt } from "../../prompts/worker.js"
import { fingerprint } from "../../storage/events.js"
import { loadExpert, nowDate, saveProposal, type LifecycleDeps } from "./shared.js"
import { toModelRef } from "../consult.js"

export interface RememberInput {
  deps: LifecycleDeps
  name: string
  /** Raw transcript text (already flattened and capped by the caller). */
  transcript: string
  steering?: string | undefined
}

export interface RememberOutcome {
  proposalId: string
  name: string
  title: string
  /** Title of the proposed waiting conversation. */
  conversationTitle: string
  statements: string[]
  summary: string
  waitingCount: number
  waitingLimit: number
  redactions: number
}

/**
 * Turn the current session into a Waiting Conversation proposal. Nothing is
 * written to the expert until `/expert apply <id>`.
 */
export async function remember(input: RememberInput): Promise<RememberOutcome> {
  const { deps } = input
  const { detail, memory } = await loadExpert(deps.root, input.name)

  const stats = memoryStats(memory)
  if (stats.waiting >= deps.options.waitingLimit) {
    throw new ExpertError(
      "limit",
      `Waiting-Limit erreicht (${stats.waiting}/${deps.options.waitingLimit}). Führe zuerst /expert memorize ${detail.name} aus, dann erneut erinnern.`,
    )
  }

  const redacted = redactSecrets(input.transcript, deps.options.redactSecrets)
  const model = toModelRef(deps.sessionModel)
  const answer = await deps.generate({
    prompt: rememberPrompt({
      title: detail.title,
      transcript: redacted.text || "(leeres Transkript)",
      steering: input.steering,
      waitingCount: stats.waiting,
    }),
    ...(model ? { model } : {}),
  })

  const parsed = parseRemember(answer.text)
  const date = nowDate(deps)
  const time = (deps.now ?? (() => new Date()))().toTimeString().slice(0, 5)
  const conversationTitle = `Sitzung vom ${date} ${time}`

  const body = [
    parsed.summary,
    parsed.statements.length > 0 ? ["", "**Merken:**", ...parsed.statements.map((line) => `- ${line}`)].join("\n") : "",
  ]
    .filter(Boolean)
    .join("\n")

  let nextMemory = addWaitingConversation(memory, conversationTitle, body)
  nextMemory = addChronosEntry(
    nextMemory,
    `${date} — Session gemerkt (${parsed.statements.length} Merksatz(e), ${stats.waiting + 1}. Waiting Conversation)`,
  )

  const summaryLines = [
    `Waiting Conversation „${conversationTitle}" vorgeschlagen.`,
    `Zusammenfassung: ${parsed.summary.replace(/\s+/g, " ").slice(0, 240)}`,
    parsed.statements.length > 0 ? `Merksätze: ${parsed.statements.length}` : "Merksätze: keine",
    redacted.count > 0 ? `Secrets redigiert: ${redacted.count}` : "",
  ].filter(Boolean)

  const record = await saveProposal(deps, {
    action: "remember",
    name: detail.name,
    summary: summaryLines.join(" · "),
    memory: nextMemory,
    archiveAppend: "",
    baseFingerprint: fingerprint(memory),
  })

  return {
    proposalId: record.id,
    name: detail.name,
    title: detail.title,
    conversationTitle,
    statements: parsed.statements,
    summary: parsed.summary,
    waitingCount: stats.waiting + 1,
    waitingLimit: deps.options.waitingLimit,
    redactions: redacted.count,
  }
}