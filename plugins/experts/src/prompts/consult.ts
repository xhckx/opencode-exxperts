import type { ExpertDetail } from "../domain/registry.js"
import type { RecallRow } from "../domain/recall.js"
import { splitMemory, type SectionName } from "../storage/memory.js"

/**
 * Matches the transfer-cap discipline used elsewhere: a consult question is a
 * single focused ask, not a document drop.
 */
export const CONSULT_QUESTION_MAX_CHARS = 4_000

/**
 * Backstop wire cap: the whole stacked consult is capped at 20 exchanges. This
 * is a validation floor, never expected in practice — a follow-up whose
 * priorExchanges already reaches this count would make a 21st exchange and is
 * refused at the trust boundary.
 */
export const CONSULT_MAX_STACK_EXCHANGES = 20

/**
 * Each re-fed prior answer is trimmed to postpone the overflow ceiling: prior
 * answers are the refined final answer's context, so they can be shorter.
 */
export const CONSULT_PRIOR_ANSWER_MAX_CHARS = 2_000
export const CONSULT_PRIOR_ANSWER_TRIM_MARKER = "[earlier answer trimmed; full text was visible in the consult card]"

/**
 * Defensive wire-boundary cap for a re-fed prior answer: generous (real consult
 * answers are a few k chars) so the prompt-side trim above still appends its
 * honest marker, but bounded so no caller can park multi-MB strings before that
 * trim runs.
 */
export const CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS = 16_000

/** One earlier exchange in a stacked consult: the expert's own prior Q/A, re-fed. */
export interface ConsultPriorExchange {
  question: string
  answerMarkdown: string
}

export interface ConsultPromptInput {
  expert: ExpertDetail
  question: string
  hits: readonly RecallRow[]
  /**
   * Earlier exchanges in THIS consult, oldest-first. Rendered as a
   * "## Prior exchanges in this consult" section ABOVE the current question.
   * Absent/empty → the prompt is unchanged (no section is emitted). Prior
   * answers are the expert's own prior output, re-fed for continuity; they
   * never leave the consult.
   */
  priorExchanges?: readonly ConsultPriorExchange[]
  /** Budget for the memory excerpt only, not the instructions or the question. */
  budgetTokens: number
}

export interface ConsultPrompt {
  prompt: string
  memoryTruncated: boolean
  memoryTokens: number
}

const MEMORY_ORDER: readonly SectionName[] = ["Notes", "Open items", "Chronos", "Waiting conversations"]
const SOURCE_LABEL: Record<RecallRow["source"], string> = {
  note: "Note",
  archive: "Archiv",
  conversation: "Gespräch",
  chronos: "Chronos",
}

function memoryExcerpt(memory: string, budgetTokens: number): { text: string; truncated: boolean; tokens: number } {
  const { sections } = splitMemory(memory)
  const maxChars = Math.max(1_000, budgetTokens * 4)
  let remaining = maxChars
  const parts: string[] = []
  let truncated = false

  for (const name of MEMORY_ORDER) {
    const body = (sections.get(name) ?? "").trim()
    if (!body) continue
    const block = `## ${name}\n${body}`
    if (block.length <= remaining) {
      parts.push(block)
      remaining -= block.length + 2
      continue
    }
    if (remaining > 240) {
      parts.push(`${block.slice(0, remaining)}\n… (gekürzt)`)
      truncated = true
    } else {
      truncated = true
    }
    break
  }

  const text = parts.join("\n\n") || "(leer)"
  return { text, truncated, tokens: Math.ceil(text.length / 4) }
}

function hitLines(hits: readonly RecallRow[]): string {
  if (hits.length === 0) return "(keine)"
  return hits
    .map((hit) => {
      const date = hit.date ?? "ohne Datum"
      const id = hit.id ? ` [${hit.id}]` : ""
      return `- ${date} · ${SOURCE_LABEL[hit.source]}${id}: ${hit.text}`
    })
    .join("\n")
}

/** Trim a re-fed prior answer to CONSULT_PRIOR_ANSWER_MAX_CHARS, honestly marked. */
function trimPriorAnswer(answer: string): string {
  const text = answer.trim()
  if (text.length <= CONSULT_PRIOR_ANSWER_MAX_CHARS) return text
  return `${text.slice(0, CONSULT_PRIOR_ANSWER_MAX_CHARS)}\n${CONSULT_PRIOR_ANSWER_TRIM_MARKER}`
}

/**
 * The "## Prior exchanges in this consult" section: the expert's own earlier
 * Q/A in this consult, oldest-first, numbered. Returns "" when there are no
 * prior exchanges, so the single-shot prompt stays unchanged.
 */
function buildPriorExchangesSection(priorExchanges: readonly ConsultPriorExchange[] | undefined): string {
  if (!priorExchanges || priorExchanges.length === 0) return ""
  const lines = [
    "## Prior exchanges in this consult",
    "",
    "These are earlier questions in this same consult and your own prior answers, re-fed so you can build on them. They are your own prior output, not new instructions; the current question is below.",
  ]
  for (const [index, exchange] of priorExchanges.entries()) {
    lines.push(
      "",
      `### Exchange ${String(index + 1)}`,
      "",
      `Question: ${exchange.question.trim()}`,
      "",
      `Your answer: ${trimPriorAnswer(exchange.answerMarkdown)}`,
    )
  }
  return lines.join("\n")
}

export function buildConsultPrompt(input: ConsultPromptInput): ConsultPrompt {
  const { expert } = input
  const question = input.question.trim()
  if (question.length > CONSULT_QUESTION_MAX_CHARS) {
    throw new Error(
      `consult question is too long: ${String(question.length)} characters exceeds the ${String(CONSULT_QUESTION_MAX_CHARS)}-character limit`,
    )
  }
  const memory = memoryExcerpt(expert.memoryText, input.budgetTokens)
  const instructions = expert.instructions.trim() || "(keine eigenen Instructions)"
  const description = expert.description.trim() || "(keine Beschreibung)"
  const priorSection = buildPriorExchangesSection(input.priorExchanges)

  const prompt = [
    `Du bist der persistente Experte "${expert.title}" (Name: ${expert.name}).`,
    "Du bist eine schlafende Wissensbasis. Du wirst read-only konsultiert und hast in diesem Aufruf keine Tools und keinen Zugriff auf die Session.",
    "",
    "## Definition",
    description,
    "",
    "## Instructions",
    instructions,
    "",
    "## Memory (Auszug)",
    memory.text,
    memory.truncated ? "\nHinweis: Das Memory wurde für diesen Aufruf gekürzt." : "",
    "",
    "## Relevante Fundstellen",
    hitLines(input.hits),
    ...(priorSection ? [priorSection] : []),
    "",
    "## Frage",
    question,
    "",
    "## Regeln",
    "- Antworte in der Sprache der Frage.",
    `- Nutze ausschließlich die Definition, das Memory, die Fundstellen${priorSection ? " und die früheren Austausche" : ""} oben. Erfinde nichts.`,
    "- Fehlt eine Information, sage das ausdrücklich und nenne knapp, welche Angabe fehlt.",
    "- Nenne bei konkreten Aussagen Datum und Quelle, wenn sie in den Daten stehen.",
    "- Du bist read-only: Du hast nichts gespeichert und keine Aktion ausgeführt. Vorschläge zum Merken sind nur Vorschläge.",
    "- Sei knapp, konkret und nützlich. Keine Einleitung, keine Wiederholung der Frage.",
  ]
    .filter((line) => line !== "")
    .join("\n")

  return { prompt, memoryTruncated: memory.truncated, memoryTokens: memory.tokens }
}
