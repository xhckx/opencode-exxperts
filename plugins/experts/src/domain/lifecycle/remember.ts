import { redactSecrets } from "../../redaction.js"
import { memoryStats, addChronosEntry, addWaitingConversation, estimateTokens } from "../../storage/memory.js"
import { effectiveBudgetTokens } from "../../storage/maintenance.js"
import { ExpertError } from "../../storage/paths.js"
import {
  parseRemember,
  rememberPrompt,
  rememberPartPrompt,
  rememberFinalPrompt,
  rememberPartShortenPrompt,
  withHighLevelLines,
} from "../../prompts/worker.js"
import { fingerprint } from "../../storage/events.js"
import { loadExpert, nowDate, saveProposal, type LifecycleDeps } from "./shared.js"
import { toModelRef, type ModelLike } from "../consult.js"
import {
  type RememberContext,
  type RememberItem,
  type RememberStretch,
  type RememberPartsPlan,
  rememberNoLineMessage,
  REMEMBER_PART_NOTE_CEILING_TOKENS,
  REMEMBER_PART_PARALLELISM,
  REMEMBER_SPLIT_DEPTH,
  planRememberParts,
  splitRememberStretch,
} from "./two-stage.js"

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

interface MessageRange {
  first: number
  last: number
}

/**
 * Splits a rendered transcript into user/assistant messages. A line without a
 * role prefix joins the message before it; a leading line without a prefix
 * belongs to no turn and is dropped, the way a rendered transcript drops the
 * cut marker it prepends.
 */
function parseTranscriptItems(text: string): RememberItem[] {
  const items: RememberItem[] = []
  for (const line of text.split("\n")) {
    const match = /^(NUTZER|ASSISTENT):\s?/.exec(line)
    if (match) {
      items.push({ role: match[1] === "NUTZER" ? "user" : "assistant", text: line.slice(match[0].length) })
    } else if (items.length > 0) {
      const previous = items[items.length - 1]!
      previous.text += `\n${line}`
    }
  }
  return items
}

function messageModel(model: ModelLike | undefined): { provider: string; model: string } {
  return model ? { provider: model.providerID, model: model.id } : { provider: "", model: "memory" }
}

/**
 * Stage A: every part read on its own, at most three at a time, in order of
 * their place in the conversation. A part ends on its own and never stops the
 * others: a reply that fails for no named cause is read once more; a refused
 * one is read again in halves with the high-level lines, and a reply that came
 * back empty in plain halves, down to quarters. A stretch still not read leaves
 * no words in the notes: its messages are returned in `unread`, and the final
 * call is told once that they were not read. A note far over its ceiling is
 * read once more with a shorter instruction; if it is still long, the shorter of
 * the two stays.
 */
async function readRememberParts(input: {
  deps: LifecycleDeps
  sessionModel: ModelLike | undefined
  context: RememberContext
  plan: RememberPartsPlan
}): Promise<{ notes: string[]; unread: MessageRange[] }> {
  const { deps, sessionModel, plan } = input
  const { context } = input
  const { parts } = plan
  const notes: string[] = new Array(parts.length).fill("")
  const unread: MessageRange[] = []

  // The message indices each part covers, so a stretch left unread can name them.
  const partRanges: MessageRange[] = []
  let offset = 0
  for (const part of parts) {
    partRanges.push({ first: offset + 1, last: offset + part.items.length })
    offset += part.items.length
  }

  const model = toModelRef(sessionModel)
  const generate = (prompt: string): Promise<string> => deps.generate({ prompt, ...(model ? { model } : {}) }).then((result) => result.text)

  // One stretch: a whole part, or a half or quarter of a refused one.
  const readStretch = async (stretch: RememberStretch, partNumber: number, depth: number, highLevel: boolean, range: MessageRange): Promise<string | null> => {
    const basePrompt = rememberPartPrompt({ context, items: stretch.items, partNumber, partCount: parts.length })
    const prompt = highLevel ? withHighLevelLines(basePrompt) : basePrompt
    let note: string | null = null
    let split: "refused" | "plain" | null = null
    let failed: unknown = new Error(rememberNoLineMessage(messageModel(sessionModel)))
    for (let attempt = 1; attempt <= 2 && note === null && split === null; attempt++) {
      try {
        const text = await generate(prompt)
        if (text.trim()) note = text.trim()
        else {
          // An empty reply: the model had nothing to say about this part, so it is
          // read in plain halves like a cut reply, at the next size down.
          split = "plain"
          failed = new Error(rememberNoLineMessage(messageModel(sessionModel)))
        }
      } catch (error) {
        // The model refused the part: it is read again in halves with the
        // high-level lines, never the same call again.
        failed = error
        split = "refused"
      }
    }
    const halves = note === null && depth < REMEMBER_SPLIT_DEPTH ? splitRememberStretch(stretch) : null
    if (note === null) {
      // A refused stretch with no halves (one short message) is read once more, whole, with the high-level lines.
      if (!halves && split === "refused" && !highLevel) return readStretch(stretch, partNumber, depth, true, range)
      // Any other failure that outlasts the halves stops Remember.
      if (!halves && split !== "refused") throw failed
      // Only a refusal may leave a stretch unread; its messages are named in the final call.
      unread.push(range)
      return null
    }
    const noteTokens = estimateTokens(note)
    if (noteTokens > 2 * REMEMBER_PART_NOTE_CEILING_TOKENS) {
      try {
        const shorter = await generate(rememberPartShortenPrompt(prompt, noteTokens))
        const text = shorter.trim()
        if (text && text.length < note.length) note = text
      } catch {
        // An optional shorter ask: the note it had is kept.
      }
    }
    return note
  }

  const readPart = async (index: number): Promise<void> => {
    notes[index] = (await readStretch(parts[index]!, index + 1, 0, false, partRanges[index]!)) ?? ""
  }

  let next = 0
  const lanes = Array.from({ length: Math.min(REMEMBER_PART_PARALLELISM, parts.length) }, async () => {
    while (next < parts.length) {
      const index = next
      next += 1
      await readPart(index)
    }
  })
  await Promise.all(lanes)

  // In the conversation's order, neighbours joined, so the final call reads one span per gap.
  unread.sort((a, b) => a.first - b.first)
  const spans = unread.reduce<MessageRange[]>((joined, range) => {
    const last = joined.at(-1)
    if (last && range.first <= last.last + 1) last.last = Math.max(last.last, range.last)
    else joined.push({ ...range })
    return joined
  }, [])
  return { notes, unread: spans }
}

/**
 * Turn the current session into a Waiting Conversation proposal. Nothing is
 * written to the expert until `/expert apply <id>`. A transcript that fits
 * beside the notes is read in one pass; a longer one is read in parts, and the
 * end verbatim (two-stage).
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
  const text = redacted.text
  const budget = effectiveBudgetTokens(deps.root, input.name, deps.options)
  const model = toModelRef(deps.sessionModel)

  let summary: string
  let statements: string[]

  if (estimateTokens(text) <= budget) {
    const answer = await deps.generate({
      prompt: rememberPrompt({
        title: detail.title,
        transcript: text || "(leeres Transkript)",
        steering: input.steering,
        waitingCount: stats.waiting,
      }),
      ...(model ? { model } : {}),
    })
    const parsed = parseRemember(answer.text)
    summary = parsed.summary
    statements = parsed.statements
  } else {
    const context: RememberContext = { title: detail.title, density: "standard", memory, steering: input.steering }
    const plan = planRememberParts(context, parseTranscriptItems(text), budget)
    const { notes, unread } = await readRememberParts({ deps, sessionModel: deps.sessionModel, context, plan })
    const final = rememberFinalPrompt({ context, notes, parts: plan.parts, tail: plan.tail, readCount: plan.readCount, unread })
    const answer = await deps.generate({ prompt: final.prompt, ...(model ? { model } : {}) })
    const parsed = parseRemember(answer.text)
    summary = parsed.summary
    statements = parsed.statements
  }

  const date = nowDate(deps)
  const time = (deps.now ?? (() => new Date()))().toTimeString().slice(0, 5)
  const conversationTitle = `Sitzung vom ${date} ${time}`

  const body = [
    summary,
    statements.length > 0 ? ["", "**Merken:**", ...statements.map((line) => `- ${line}`)].join("\n") : "",
  ]
    .filter(Boolean)
    .join("\n")

  let nextMemory = addWaitingConversation(memory, conversationTitle, body)
  nextMemory = addChronosEntry(
    nextMemory,
    `${date} — Session gemerkt (${statements.length} Merksatz(e), ${stats.waiting + 1}. Waiting Conversation)`,
  )

  const summaryLines = [
    `Waiting Conversation „${conversationTitle}" vorgeschlagen.`,
    `Zusammenfassung: ${summary.replace(/\s+/g, " ").slice(0, 240)}`,
    statements.length > 0 ? `Merksätze: ${statements.length}` : "Merksätze: keine",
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
    statements,
    summary,
    waitingCount: stats.waiting + 1,
    waitingLimit: deps.options.waitingLimit,
    redactions: redacted.count,
  }
}