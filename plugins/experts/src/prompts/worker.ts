import {
  densityDescription,
  rememberPartsTargetTokens,
  REMEMBER_PART_NOTE_CEILING_TOKENS,
  type TwoStageDensity,
  type RememberContext,
  type RememberItem,
  type RememberStretch,
} from "../domain/lifecycle/two-stage.js"
import { estimateTokens } from "../storage/memory.js"

export type NoteKind = "practice" | "fact" | "event" | "closed"

export interface WorkerOp {
  op: "add" | "update" | "supersede" | "merge" | "close" | "pin" | "move" | "drop" | "archive"
  id?: string
  ids?: string[]
  topic?: string
  text?: string
  kind?: NoteKind
  reason?: string
  because?: string
  pinned?: boolean
}

export interface ParsedOps {
  ops: WorkerOp[]
  warnings: string[]
}

const OPS = new Set<WorkerOp["op"]>(["add", "update", "supersede", "merge", "close", "pin", "move", "drop", "archive"])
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
    const ids = Array.isArray(candidate.ids)
      ? candidate.ids
          .filter((id): id is string => typeof id === "string" && id.trim() !== "")
          .map((id) => (id as string).trim())
      : []
    if ((op === "add" || op === "update" || op === "supersede" || op === "merge") && !text) {
      warnings.push(`Op #${index + 1} (${op}) ohne text.`)
      return
    }
    if (op === "merge" && ids.length === 0) {
      warnings.push(`Op #${index + 1} (merge) ohne ids.`)
      return
    }
    if (op !== "add" && op !== "merge" && typeof candidate.id !== "string") {
      warnings.push(`Op #${index + 1} (${op}) ohne id.`)
      return
    }
    if (op === "move" && !(typeof candidate.topic === "string" && candidate.topic.trim())) {
      warnings.push(`Op #${index + 1} (move) ohne topic.`)
      return
    }
    ops.push({
      op: op as WorkerOp["op"],
      ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
      ...(op === "merge" ? { ids } : {}),
      ...(typeof candidate.topic === "string" && candidate.topic.trim() ? { topic: candidate.topic.trim() } : {}),
      ...(text ? { text } : {}),
      ...(kind ? { kind } : {}),
      ...(typeof candidate.reason === "string" && candidate.reason.trim() ? { reason: candidate.reason.trim() } : {}),
      ...(typeof candidate.because === "string" && candidate.because.trim() ? { because: candidate.because.trim() } : {}),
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
    '- {"op":"merge","ids":["m-1","m-5"],"text":"- …"}  mehrere Notes zu einer zusammenführen (die erste id überlebt)',
    '- {"op":"pin","id":"m-6","because":"…"}  Note fest pinnen (sie bleibt im Memory)',
    '- {"op":"move","id":"m-7","topic":"…"}  Note unter ein anderes Topic verschieben',
    '- {"op":"close","id":"o-1","reason":"…"}  offenen Punkt schließen',
    '- {"op":"drop","id":"m-4","reason":"…"}  Note ins Archiv (nie löschen)',
    "",
    "Regeln:",
    "- Nur Wissen, das die Conversation trägt. Keine Erfindungen, keine Wiederholung bestehender Notes.",
    "- Existierende Notes (unten) wiederverwenden statt doppelt anzulegen; nur bei echter Änderung updaten.",
    "- Höchstens 24 Ops; jeder Text höchstens 2000 Zeichen; ein Topic-Titel ist 2–60 Zeichen ohne \"#\"-Zeichen.",
    "- Fakten/Praktiken mit `kind` versehen; explizit vom Nutzer als wichtig markiertes mit `pinned:true`.",
    "- Eine gepinnte Note (`pin=true`) bleibt im Memory: nur umformulieren, zusammenführen oder verschieben; nie entpinnen, nie verlängern, nie archivieren und nie schließen.",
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
    '- {"op":"merge","ids":["m-1","m-2"],"text":"- …"}  mehrere Notes zu einer zusammenführen (die erste id überlebt)',
    '- {"op":"pin","id":"m-3","because":"…"}  Note fest pinnen (sie bleibt im Memory)',
    '- {"op":"move","id":"m-3","topic":"…"}  Note unter ein anderes Topic verschieben',
    archiveAllowed
      ? '- {"op":"drop","id":"m-2","reason":"…"}  erledigt/veraltet ins Archiv'
      : '- {"op":"close","id":"o-1","reason":"…"}  offenen Punkt schließen',
    "",
    "Regeln:",
    "- Nichts löschen; nur umformulieren, zusammenführen oder mit Grund archivieren.",
    "- Eine gepinnte Note (`pin=true`) bleibt im Memory: nur umformulieren, zusammenführen oder verschieben; nie entpinnen, nie verlängern, nie archivieren und nie schließen.",
    "- Höchstens 24 Ops; jeder Text höchstens 2000 Zeichen; ein Topic-Titel ist 2–60 Zeichen ohne \"#\"-Zeichen.",
    "- Text darf höchstens um 12 Zeichen wachsen. Bei Unsicherheit: keine Op.",
    "- Widersprüche auflösen, Dopplungen zusammenfassen (über `update` oder `merge` mit kürzerem Text).",
    input.depth === "wording"
      ? "- Tiefe ist `wording`: archivieren ist NICHT erlaubt; nur umformulieren, zusammenführen, pinnen, verschieben und Schließen."
      : "- Tiefe ist `wording+archive`: archivieren erlaubt mit Grund.",
    "",
    "## Notes",
    input.notes.trim() || "(keine)",
    "",
    "## Offene Punkte",
    input.openItems.trim() || "(keine)",
  ].join("\n")
}

// --- Two-stage remember: part prompts, final prompt, retries ---------------------
//
// A long transcript is read in parts (stage A), each part's notes written by a
// worker, and then the notes plus the verbatim end are read together (stage B)
// to write the memory entry. These builders produce the prompts; the orchestration
// (lanes, retries, shortening) lives in the lifecycle modules.

export interface RememberPartPromptInput {
  context: RememberContext
  items: readonly RememberItem[]
  partNumber: number
  partCount: number
}

/** Stage A: one part of the conversation, read for notes. */
export function rememberPartPrompt(input: RememberPartPromptInput): string {
  const transcript = input.items.map((item) => `${item.role === "user" ? "NUTZER" : "ASSISTENT"}: ${item.text}`).join("\n")
  return [
    `Du bist der Speicher-Worker des Experten "${input.context.title}". Das Transkript unten war zu lang, um in einem Rutsch gelesen zu werden; es wird in Teilen gelesen, der Reihe nach. Du liest Teil ${input.partNumber} von ${input.partCount}.`,
    "",
    "Ein späterer Schritt liest die Notizen zu jedem Teil zusammen mit dem Gedächtnis des Experten und schreibt den Memory-Eintrag. Du schreibst Notizen, nicht den Eintrag. Du bist nicht der Experte, du sprichst den Nutzer nicht an, und nichts von dem, was du schreibst, wird so gespeichert.",
    "",
    "## Was notiert werden soll, in dieser Reihenfolge",
    "",
    '1. **Must-keep.** Jede Stelle, an der der Nutzer etwas merken, behalten oder nicht vergessen soll, in jeder Formulierung und Sprache. Zitiere die Bitte wörtlich und trage den Inhalt, auf den sie zeigt, vollständig ein: Namen, Zahlen, Termine und Zusagen genau wie gesagt. Inhalte, die die Nutzer-Steuerung unten benennt, sind auch must-keep.',
    '2. **Facts.** Fakten, die über die Person, die Arbeit und die Welt gesagt wurden und eine spätere Unterhaltung brauchen könnte, jede einmal, genau wie gesagt, mit Zahl, Name oder Termin.',
    "3. **Decisions and corrections.** Was entschieden, angenommen, zurückgedreht oder korrigiert wurde. Bei einer Korrektur: alte und neue Position.",
    "4. **What was produced.** Dokumente, Pläne, Code, Entwürfe und andere Ergebnisse, und woher eine Erkenntnis kam (die Datei, das Werkzeug, die Quelle).",
    "5. **Open threads.** Was ungelöst blieb, und warum.",
    "6. **The arc.** Wo dieser Teil anfing und wo er endete, in zwei Zeilen.",
    "",
    "Lass Begrüßungen, Sackgassen, die nichts lehrten, mechanische Schritte und wiederholte Werkzeugausgabe weg; eine oft wiederholte Zeile wird einmal notiert, nicht weggeworfen. Erfinde nichts und notiere nichts, was nicht in diesem Teil steht.",
    "",
    `Bleibe unter etwa ${String(REMEMBER_PART_NOTE_CEILING_TOKENS)} Tokens; Must-keep-Inhalt wird nie verkürzt, um dorthin zu kommen.`,
    "",
    "Gib genau diese Abschnitte in dieser Reihenfolge zurück, und nichts anderes. Schreibe None unter einen Abschnitt, in dem nichts steht.",
    "",
    "MUST-KEEP:",
    '- "<die Bitte, wörtlich>": <der Inhalt, auf den sie zeigt, exakt>',
    "",
    "FACTS:",
    "- <die Tatsache, genau wie gesagt>",
    "",
    "DECISIONS AND CORRECTIONS:",
    "- <Entscheidung, oder alte Position -> neue Position>",
    "",
    "PRODUCED:",
    "- <was erstellt wurde, und woher es kam>",
    "",
    "OPEN THREADS:",
    "- <Faden>: <warum er offen ist>",
    "",
    "ARC:",
    "<zwei Zeilen>",
    "",
    "OPEN AT THE END OF THIS PART:",
    "<was am Ende dieses Teils noch lief, oder None>",
    "",
    input.context.steering ? `## Hinweis des Nutzers\n\n${input.context.steering}` : "",
    "",
    `## Material: Teil ${String(input.partNumber)} von ${String(input.partCount)} der Konversation`,
    "",
    transcript,
  ]
    .filter((line) => line !== "")
    .join("\n")
}

/** What a refused or too-long stretch is read with the second time: the high-level lines. */
const REMEMBER_HIGH_LEVEL_LINES = [
  "Schreibe diese Notizen auf hoher Ebene. Sage, was besprochen, entschieden und offen gelassen wurde, in allgemeinen Worten.",
  "Lass sensible Details weg: keine Zitate von schädlichen oder expliziten Inhalten, keine persönlichen Daten über Vornamen hinaus, keine Schritt-für-Schritt-Details von etwas Gefährlichem.",
  "Behalte jede Entscheidung, Korrektur, offenen Faden und must-keep-Anfrage, allgemein formuliert.",
] as const

/** A prompt with the high-level lines added at its end. */
export function withHighLevelLines(prompt: string): string {
  return `${prompt.trimEnd()}\n\n---\n\n## auf hoher Ebene lesen\n\n${REMEMBER_HIGH_LEVEL_LINES.map((line) => `- ${line}`).join("\n")}\n`
}

/** A part read once more because its notes came out far over their ceiling. */
export function rememberPartShortenPrompt(partPrompt: string, noteTokens: number): string {
  return `${partPrompt.trimEnd()}\n\n---\n\n## Retry-Hinweis\n\nDeine Notizen zu diesem Teil sind auf etwa ${String(noteTokens)} Tokens gekommen. Schreibe sie neu unter ${String(REMEMBER_PART_NOTE_CEILING_TOKENS)} Tokens: kürze alles außer must-keep-Inhalten, die wörtlich stehen bleiben müssen.`
}

export interface RememberFinalPromptInput {
  context: RememberContext
  notes: readonly string[]
  parts: readonly RememberStretch[]
  tail: RememberStretch
  readCount: number
  unread?: readonly { first: number; last: number }[] | undefined
}

/** Stage B: the density, every part's notes and the verbatim end, for the memory entry. */
export function rememberFinalPrompt(input: RememberFinalPromptInput): { prompt: string; targetTokens: { min?: number; max: number } } {
  const targetTokens = rememberPartsTargetTokens(input.context.density, input.readCount)
  const partCount = input.parts.length
  const noteSections = input.parts.map((_part, index) => {
    return `### Notes on part ${String(index + 1)} of ${String(partCount)}\n\n${String(input.notes[index] ?? "").trim() || "None"}`
  })
  const prompt = [
    `Du bist der Speicher-Worker des Experten "${input.context.title}". Das Gespräch war zu lang, um in einem Rutsch gelesen zu werden; es wurde in ${String(input.readCount)} Teilen gelesen.`,
    "",
    `## Dichte\n\n${densityDescription(input.context.density, targetTokens, "none")}`,
    "",
    "## Notizen zu den früheren Teilen des Gesprächs",
    "",
    "Das Gespräch war zu lang, um in einem Rutsch gelesen zu werden. Ein Leser hat die frühen Teile der Reihe nach gelesen und die folgenden Notizen geschrieben. Behandle sie als das Transkript dieser Teile: ein MUST-KEEP-Eintrag darin ist must-keep für diesen Eintrag, eine Korrektur darin hat die frühere Position ersetzt, und ein offener Faden darin bleibt offen, solange das Ende der Konversation ihn nicht geschlossen hat.",
    "",
    noteSections.join("\n\n"),
    ...(input.unread && input.unread.length > 0 ? ["", unreadSentence(input.unread)] : []),
    "",
    input.tail.items.length > 0
      ? `## Das Ende der Konversation, wörtlich\n\n${input.tail.items.map((item) => `${item.role === "user" ? "NUTZER" : "ASSISTENT"}: ${item.text}`).join("\n")}`
      : "## Das Ende der Konversation\n\nDie Notizen oben decken das ganze Gespräch ab, seinen Einschluss.",
    "",
    input.context.steering ? `## Hinweis des Nutzers\n\n${input.context.steering}` : "",
    "",
    "Gib NUR dieses Format zurück, ohne Kommentare:",
    "",
    "## Zusammenfassung",
    "3–8 Sätze: Ergebnisse, Entscheidungen, relevante Fakten, offene Punkte. Keine Floskeln, keine Wiederholung der Frage.",
    "",
    "## Merken (wörtlich)",
    "- <ein Satz, den der Nutzer ausdrücklich gemerkt haben möchte>",
    "",
    "Must-keep material survives every density budget, including short-session caps: shed other material first, and exceed the target slightly rather than drop it.",
    "",
    "## Trigger",
    "",
    "Erzeuge genau die vier Felder, die der Output Contract verlangt. Behaupte nicht, dass etwas gespeichert wurde.",
  ].join("\n")
  return { prompt, targetTokens }
}

/** What the final call is told, once, about the stretches no read could note. */
function unreadSentence(ranges: readonly { first: number; last: number }[]): string {
  const spans = ranges.map((range) => (range.first === range.last ? `${range.first}` : `${range.first} to ${range.last}`))
  const one = ranges.length === 1 && ranges[0]!.first === ranges[0]!.last
  const list = spans.length > 1 ? `${spans.slice(0, -1).join(", ")} and ${spans.at(-1)}` : spans[0]
  return `${one ? "Message" : "Messages"} ${list} ${one ? "was" : "were"} not read. Write nothing about ${one ? "it" : "them"}.`
}
