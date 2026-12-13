import type { ExpertDetail } from "../domain/registry.js"
import type { RecallRow } from "../domain/recall.js"
import { splitMemory, type SectionName } from "../storage/memory.js"

export interface ConsultPromptInput {
  expert: ExpertDetail
  question: string
  hits: readonly RecallRow[]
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

export function buildConsultPrompt(input: ConsultPromptInput): ConsultPrompt {
  const { expert } = input
  const memory = memoryExcerpt(expert.memoryText, input.budgetTokens)
  const instructions = expert.instructions.trim() || "(keine eigenen Instructions)"
  const description = expert.description.trim() || "(keine Beschreibung)"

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
    "",
    "## Frage",
    input.question.trim(),
    "",
    "## Regeln",
    "- Antworte in der Sprache der Frage.",
    "- Nutze ausschließlich die Definition, das Memory und die Fundstellen oben. Erfinde nichts.",
    "- Fehlt eine Information, sage das ausdrücklich und nenne knapp, welche Angabe fehlt.",
    "- Nenne bei konkreten Aussagen Datum und Quelle, wenn sie in den Daten stehen.",
    "- Du bist read-only: Du hast nichts gespeichert und keine Aktion ausgeführt. Vorschläge zum Merken sind nur Vorschläge.",
    "- Sei knapp, konkret und nützlich. Keine Einleitung, keine Wiederholung der Frage.",
  ]
    .filter((line) => line !== "")
    .join("\n")

  return { prompt, memoryTruncated: memory.truncated, memoryTokens: memory.tokens }
}
