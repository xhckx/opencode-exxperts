export type NoteKind = "practice" | "fact" | "event" | "closed"

export interface WorkerOp {
  op: "add" | "update" | "supersede" | "close" | "drop" | "archive"
  id?: string
  topic?: string
  text?: string
  kind?: NoteKind
  reason?: string
  pinned?: boolean
}

export interface ParsedOps {
  ops: WorkerOp[]
  warnings: string[]
}

const OPS = new Set<WorkerOp["op"]>(["add", "update", "supersede", "close", "drop", "archive"])
const KINDS = new Set<NoteKind>(["practice", "fact", "event", "closed"])

function extractJson(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) return fenced[1].trim()
  const start = text.indexOf("[")
  const end = text.lastIndexOf("]")
  if (start !== -1 && end > start) return text.slice(start, end + 1).trim()
  return null
}

/** Pulls a validated ops array out of a worker answer; bad entries become warnings. */
export function parseOps(text: string): ParsedOps {
  const warnings: string[] = []
  const json = extractJson(text)
  if (!json) {
    return { ops: [], warnings: ["Keine JSON-Ops in der Worker-Antwort gefunden."] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    return { ops: [], warnings: [`JSON ungültig: ${(error as Error).message}`] }
  }
  if (!Array.isArray(parsed)) return { ops: [], warnings: ["Erwartet wurde ein JSON-Array von Ops."] }

  const ops: WorkerOp[] = []
  parsed.forEach((raw, index) => {
    if (typeof raw !== "object" || raw === null) {
      warnings.push(`Op #${index + 1} ist kein Objekt.`)
      return
    }
    const candidate = raw as Record<string, unknown>
    const op = candidate.op
    if (typeof op !== "string" || !OPS.has(op as WorkerOp["op"])) {
      warnings.push(`Op #${index + 1} hat unbekanntes op "${String(op)}".`)
      return
    }
    const kind = typeof candidate.kind === "string" && KINDS.has(candidate.kind as NoteKind)
      ? (candidate.kind as NoteKind)
      : undefined
    const text = typeof candidate.text === "string" ? candidate.text.trim() : undefined
    if ((op === "add" || op === "update" || op === "supersede") && !text) {
      warnings.push(`Op #${index + 1} (${op}) ohne text.`)
      return
    }
    if (op !== "add" && typeof candidate.id !== "string") {
      warnings.push(`Op #${index + 1} (${op}) ohne id.`)
      return
    }
    ops.push({
      op: op as WorkerOp["op"],
      ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
      ...(typeof candidate.topic === "string" && candidate.topic.trim() ? { topic: candidate.topic.trim() } : {}),
      ...(text ? { text } : {}),
      ...(kind ? { kind } : {}),
      ...(typeof candidate.reason === "string" && candidate.reason.trim() ? { reason: candidate.reason.trim() } : {}),
      ...(typeof candidate.pinned === "boolean" ? { pinned: candidate.pinned } : {}),
    })
  })
  return { ops, warnings }
}

export interface RememberPromptInput {
  title: string
  transcript: string
  steering?: string | undefined
  waitingCount: number
}

export function rememberPrompt(input: RememberPromptInput): string {
  return [
    `Du bist der Speicher-Worker des Experten "${input.title}". Deine Aufgabe: aus dem Transkript einer Session eine knappe, dauerhafte Zusammenfassung für dessen Memory erzeugen.`,
    "",
    "Gib NUR dieses Format zurück, ohne Kommentare:",
    "",
    "## Zusammenfassung",
    "3–8 Sätze: Ergebnisse, Entscheidungen, relevante Fakten, offene Punkte. Keine Floskeln, keine Wiederholung der Frage.",
    "",
    "## Merken (wörtlich)",
    "- <ein Satz, den der Nutzer ausdrücklich gemerkt haben möchte>",
    "",
    "Regeln:",
    "- Nur, was im Transkript steht. Nichts erfinden, nichts hinzudichten.",
    "- Secrets sind bereits unkenntlich gemacht; behandle sie weiterhin so.",
    "- Merke-dir-Sätze wörtlich übernehmen; gib es an, wenn es keine gibt (leere Liste).",
    input.steering ? `- Zusätzliche Weisung des Nutzers: ${input.steering}` : `- Derzeitige Anzahl gespeicherter Conversations: ${input.waitingCount}.`,
    "",
    "## Transkript",
    input.transcript,
  ].join("\n")
}

export interface RememberResult {
  summary: string
  statements: string[]
}

/** Parses `## Zusammenfassung` + `## Merken (wörtlich)` from a remember worker answer. */
export function parseRemember(text: string): RememberResult {
  const normalized = text.replace(/\r\n/g, "\n")
  const summaryMatch = normalized.match(/##\s*Zusammenfassung\s*\n([\s\S]*?)(?=\n##\s|$)/i)
  const statementsMatch = normalized.match(/##\s*Merken[^#\n]*\n([\s\S]*?)(?=\n##\s|$)/i)

  const summary = (summaryMatch?.[1] ?? normalized).trim()
  const statements = (statementsMatch?.[1] ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- ") || line.startsWith("* "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean)

  return { summary: summary || "(keine Zusammenfassung)", statements }
}

export interface MemorizePromptInput {
  title: string
  conversation: string
  notes: string
  openItems: string
}

export function memorizePrompt(input: MemorizePromptInput): string {
  return [
    `Du bist der Lern-Worker des Experten "${input.title}". Eine gespeicherte Conversation soll in dauerhaftes Wissen verdichtet werden.`,
    "",
    "Antworte NUR mit einem JSON-Array von Ops. Möglich:",
    '- {"op":"add","topic":"…","text":"- …","kind":"practice|fact|event|closed","pinned":false}  neue Note',
    '- {"op":"update","id":"m-3","text":"- …"}  vorhandene Note präzisieren (Text darf höchstens 12 Zeichen länger werden)',
    '- {"op":"supersede","id":"m-2","text":"- …","topic":"…","kind":"…"}  alte Note ersetzen',
    '- {"op":"close","id":"o-1","reason":"…"}  offenen Punkt schließen',
    '- {"op":"drop","id":"m-4","reason":"…"}  Note ins Archiv (nie löschen)',
    "",
    "Regeln:",
    "- Nur Wissen, das die Conversation trägt. Keine Erfindungen, keine Wiederholung bestehender Notes.",
    "- Existierende Notes (unten) wiederverwenden statt doppelt anzulegen; nur bei echter Änderung updaten.",
    "- Höchstens 24 Ops; jeder Text höchstens 2000 Zeichen; ein Topic-Titel ist 2–60 Zeichen ohne \"#\"-Zeichen.",
    "- Fakten/Praktiken mit `kind` versehen; explizit vom Nutzer als wichtig markiertes mit `pinned:true`.",
    "- Keine leeren oder widersprüchlichen Ops; lieber fewer Ops.",
    "",
    "## Bestehende Notes",
    input.notes.trim() || "(keine)",
    "",
    "## Offene Punkte",
    input.openItems.trim() || "(keine)",
    "",
    "## Conversation",
    input.conversation,
  ].join("\n")
}

export interface ReviewPromptInput {
  title: string
  notes: string
  openItems: string
  depth: "wording" | "wording+archive"
}

export function reviewPrompt(input: ReviewPromptInput): string {
  const archiveAllowed = input.depth === "wording+archive"
  return [
    `Du bist der Review-Worker des Experten "${input.title}". Bestehende Notes sollen verdichtet und geglättet werden.`,
    "",
    "Antworte NUR mit einem JSON-Array von Ops. Möglich:",
    '- {"op":"update","id":"m-1","text":"- …"}  präziser formulieren (höchstens 12 Zeichen länger als das Alte)',
    archiveAllowed
      ? '- {"op":"drop","id":"m-2","reason":"…"}  erledigt/veraltet ins Archiv'
      : '- {"op":"close","id":"o-1","reason":"…"}  offenen Punkt schließen',
    "",
    "Regeln:",
    "- Nichts löschen; nur umformulieren oder mit Grund archivieren.",
    "- Gepinnte Notes (`pin=true`) nur umformulieren, nie entpinnen und nie verlängern.",
    "- Höchstens 24 Ops; jeder Text höchstens 2000 Zeichen; ein Topic-Titel ist 2–60 Zeichen ohne \"#\"-Zeichen.",
    "- Text darf höchstens um 12 Zeichen wachsen. Bei Unsicherheit: keine Op.",
    "- Widersprüche auflösen, Dopplungen zusammenfassen (über `update` mit kürzerem Text).",
    input.depth === "wording"
      ? "- Tiefe ist `wording`: archivieren ist NICHT erlaubt; nur Updates und Schließen."
      : "- Tiefe ist `wording+archive`: archivieren erlaubt mit Grund.",
    "",
    "## Notes",
    input.notes.trim() || "(keine)",
    "",
    "## Offene Punkte",
    input.openItems.trim() || "(keine)",
  ].join("\n")
}
