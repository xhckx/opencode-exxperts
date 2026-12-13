import { readFile } from "node:fs/promises"

export const SECTIONS = ["Chronos", "Notes", "Open items", "Waiting conversations"] as const
export type SectionName = (typeof SECTIONS)[number]

export function emptyMemory(title: string): string {
  return [
    `# Memory: ${title}`,
    "",
    "## Chronos",
    "",
    "## Notes",
    "",
    "## Open items",
    "",
    "## Waiting conversations",
    "",
  ].join("\n")
}

export function emptyArchive(title: string): string {
  return [`# Archive: ${title}`, ""].join("\n")
}

export interface MemoryStats {
  /** Notes with an `<!-- e: … -->` marker. */
  notes: number
  openItems: number
  waiting: number
  chronos: number
  /** Estimated tokens over Notes + Open items. */
  tokens: number
}

interface SplitMemory {
  preamble: string
  sections: Map<SectionName, string>
}

export function splitMemory(text: string): SplitMemory {
  const normalized = text.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  const sections = new Map<SectionName, string>()
  let preamble: string[] = []
  let current: SectionName | null = null
  let buffer: string[] = []
  const flush = () => {
    if (current) sections.set(current, buffer.join("\n"))
    buffer = []
  }
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) {
      const name = SECTIONS.find((section) => section.toLowerCase() === heading[1]!.toLowerCase())
      if (name) {
        flush()
        current = name
        continue
      }
    }
    if (current) buffer.push(line)
    else preamble.push(line)
  }
  flush()
  for (const section of SECTIONS) if (!sections.has(section)) sections.set(section, "")
  return { preamble: preamble.join("\n"), sections }
}

const NOTE_RE = /<!--\s*e:\s*([^>]*)-->/g

export function countNotes(section: string): number {
  return [...section.matchAll(NOTE_RE)].length
}

export function countHeadings(section: string): number {
  return section.split("\n").filter((line) => /^###\s+\S/.test(line)).length
}

/** Rough token estimate: ~4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.trim().length / 4)
}

export function memoryStats(text: string): MemoryStats {
  const { sections } = splitMemory(text)
  const notesSection = sections.get("Notes") ?? ""
  const openSection = sections.get("Open items") ?? ""
  return {
    notes: countNotes(notesSection),
    openItems: countNotes(openSection),
    waiting: countHeadings(sections.get("Waiting conversations") ?? ""),
    chronos: (sections.get("Chronos") ?? "").split("\n").filter((line) => line.trim().startsWith("- ")).length,
    tokens: estimateTokens(`${notesSection}\n${openSection}`),
  }
}

export async function readMemory(path: string, title: string): Promise<string> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyMemory(title)
    throw error
  }
}

export interface NoteEntry {
  topic: string
  id: string
  attrs: Record<string, string>
  /** Raw lines below the marker, including the leading `- `. */
  lines: string[]
}

const NOTE_LINE = /^<!--\s*e:\s*([^>]*)-->\s*$/

/** Parses a Notes or Open items section into entries grouped by their `###` topic. */
export function parseNotes(section: string): NoteEntry[] {
  const entries: NoteEntry[] = []
  let topic = ""
  for (const raw of section.split("\n")) {
    const heading = raw.match(/^###\s+(.+?)\s*$/)
    if (heading) {
      topic = heading[1]!
      continue
    }
    const marker = raw.match(NOTE_LINE)
    if (marker) {
      const attrs: Record<string, string> = {}
      for (const part of (marker[1] ?? "").trim().split(/\s+/)) {
        const pair = part.match(/^([A-Za-z][\w-]*)=(.*)$/)
        if (pair) attrs[pair[1]!] = (pair[2] ?? "").replace(/^["']|["']$/g, "")
      }
      entries.push({ topic, id: attrs.id ?? `m-${entries.length + 1}`, attrs, lines: [] })
      continue
    }
    const current = entries.at(-1)
    if (current && raw.trim()) current.lines.push(raw)
  }
  return entries
}

export function renderNote(entry: NoteEntry): string {
  const attrs = Object.entries(entry.attrs)
    .filter(([key]) => key !== "id")
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  const marker = `<!-- e: id=${entry.id}${attrs ? ` ${attrs}` : ""} -->`
  return [`### ${entry.topic || "Allgemein"}`, marker, ...entry.lines].join("\n")
}

export function renderNotes(entries: readonly NoteEntry[]): string {
  if (entries.length === 0) return ""
  const topics: string[] = []
  for (const entry of entries) if (!topics.includes(entry.topic)) topics.push(entry.topic)
  return topics
    .map((topic) =>
      entries
        .filter((entry) => entry.topic === topic)
        .map(renderNote)
        .join("\n\n"),
    )
    .join("\n\n")
}

/** Rebuilds the document from a preamble plus section bodies, normalising whitespace. */
export function serializeMemory(preamble: string, sections: ReadonlyMap<SectionName, string>): string {
  const head = preamble.replace(/\s+$/, "")
  const blocks = SECTIONS.map((name) => `## ${name}\n${(sections.get(name) ?? "").replace(/^\n+|\s+$/g, "")}`)
  return `${head}\n\n${blocks.join("\n\n")}\n`
}

/** Replaces one section and returns the rewritten document. */
export function setSection(memoryText: string, name: SectionName, body: string): string {
  const { preamble, sections } = splitMemory(memoryText)
  sections.set(name, body)
  return serializeMemory(preamble, sections)
}

export function getSection(memoryText: string, name: SectionName): string {
  return splitMemory(memoryText).sections.get(name) ?? ""
}

/** Appends a waiting conversation (`### title` + body). Newest last. */
export function addWaitingConversation(memoryText: string, title: string, body: string): string {
  const current = getSection(memoryText, "Waiting conversations").replace(/\s+$/, "")
  const block = [`### ${title}`, body.trim()].filter(Boolean).join("\n")
  return setSection(memoryText, "Waiting conversations", [current, block].filter(Boolean).join("\n\n"))
}

/** Appends one `- …` line to Chronos. */
export function addChronosEntry(memoryText: string, line: string): string {
  const current = getSection(memoryText, "Chronos").replace(/\s+$/, "")
  const entry = `- ${line.replace(/^-\s*/, "")}`
  return setSection(memoryText, "Chronos", [current, entry].filter(Boolean).join("\n"))
}

export interface WaitingBlock {
  title: string
  body: string
}

/** Splits Waiting conversations into `### title` blocks, oldest first. */
export function parseWaiting(memoryText: string): WaitingBlock[] {
  const section = getSection(memoryText, "Waiting conversations")
  const parts = section.split(/^###\s+/m).map((part) => part.trim()).filter(Boolean)
  return parts.map((part) => {
    const newline = part.indexOf("\n")
    if (newline === -1) return { title: part, body: "" }
    return { title: part.slice(0, newline).trim(), body: part.slice(newline + 1).trim() }
  })
}

export function clearWaiting(memoryText: string): string {
  return setSection(memoryText, "Waiting conversations", "")
}
