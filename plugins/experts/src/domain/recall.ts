import { readFile } from "node:fs/promises"
import { splitMemory } from "../storage/memory.js"
import { expertPaths } from "../storage/paths.js"
import { getExpert } from "./registry.js"
import { buildIndex, search, type SearchDocument, type SearchSource } from "./search.js"

export type RecallSource = "note" | "archive" | "conversation" | "chronos"
export type RecallScope = "notes" | "open" | "waiting" | "chronos" | "archive"

export const ALL_SCOPES: readonly RecallScope[] = ["notes", "open", "waiting", "chronos", "archive"]

export interface RecallRow {
  date: string | null
  source: RecallSource
  text: string
  id?: string
}

export interface RecallOptions {
  scopes?: readonly RecallScope[]
  limit?: number
}

/**
 * What a recall actually showed: the note and archive rows with a real id.
 * Conversation and chronos rows, and rows without one, never count as use.
 */
export function countableRows(rows: readonly RecallRow[]): { id: string; source: "note" | "archive" }[] {
  const shown: { id: string; source: "note" | "archive" }[] = []
  for (const row of rows) {
    if ((row.source === "note" || row.source === "archive") && typeof row.id === "string" && row.id.length > 0) {
      shown.push({ id: row.id, source: row.source })
    }
  }
  return shown
}

export interface RecallResult {
  name: string
  query: string
  rows: RecallRow[]
  /** Number of entries that matched before the limit was applied. */
  total: number
}

export interface RecallTextInput {
  name: string
  query: string
  memory: string
  archive: string
  scopes?: readonly RecallScope[]
  limit?: number
}

interface Candidate {
  row: RecallRow
  doc: SearchDocument
}

const NOTE_MARKER = /<!--\s*e:\s*([^>]*)-->/g

/**
 * The on-disk format carries a fourth source the search module does not know:
 * "chronos". It is indexed as a note; the local source is reported on the row.
 */
const INDEX_SOURCE: Record<RecallSource, SearchSource> = {
  note: "note",
  archive: "archive",
  conversation: "conversation",
  chronos: "note",
}

const MONTHS: Record<string, string> = {
  januar: "01", january: "01", jan: "01",
  februar: "02", february: "02", feb: "02",
  "märz": "03", maerz: "03", march: "03", mar: "03",
  april: "04", apr: "04",
  mai: "05", may: "05",
  juni: "06", june: "06", jun: "06",
  juli: "07", july: "07", jul: "07",
  august: "08", aug: "08",
  september: "09", sept: "09", sep: "09",
  oktober: "10", october: "10", okt: "10", oct: "10",
  november: "11", nov: "11",
  dezember: "12", december: "12", dez: "12", dec: "12",
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const part of raw.trim().split(/\s+/)) {
    const match = part.match(/^([A-Za-z][\w-]*)=(.*)$/)
    if (!match) continue
    attrs[match[1]!] = (match[2] ?? "").replace(/^["']|["']$/g, "")
  }
  return attrs
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/** Lowercase, fold umlauts and diacritics, canonicalise dates and thousands. */
export function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, "$1-$2-$3")
    .replace(/\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/g, (_, day: string, month: string, year: string) => {
      return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
    })
    .replace(/\b(\d{1,3}(?:[.,]\d{3})+)\b/g, (value) => value.replace(/[.,]/g, ""))
    .replace(/\b(\d+(?:[.,]\d+)?)\s*k\b/g, (_, value: string) => {
      const number = Number.parseFloat(value.replace(",", "."))
      return Number.isFinite(number) ? String(Math.round(number * 1000)) : value
    })
}

/** Finds the first recognisable date and returns it as `YYYY-MM-DD`. */
export function extractDate(input: string): string | null {
  const text = input.toLowerCase()
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const dotted = text.match(/\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/)
  if (dotted) return `${dotted[3]}-${dotted[2]!.padStart(2, "0")}-${dotted[1]!.padStart(2, "0")}`
  const named = text.match(/\b(\d{1,2})\.?\s*(januar|january|jan|februar|february|feb|märz|maerz|march|mar|april|apr|mai|may|juni|june|jun|juli|july|jul|august|aug|september|sept|sep|oktober|october|okt|oct|november|nov|dezember|december|dez|dec)\.?\s+(\d{4})\b/)
  if (named) return `${named[3]}-${MONTHS[named[2]!] ?? "01"}-${named[1]!.padStart(2, "0")}`
  const monthYear = text.match(/\b(januar|january|jan|februar|february|feb|märz|maerz|march|mar|april|apr|mai|may|juni|june|jun|juli|july|jul|august|aug|september|sept|sep|oktober|october|okt|oct|november|nov|dezember|december|dez|dec)\.?\s+(\d{4})\b/)
  if (monthYear) return `${monthYear[2]}-${MONTHS[monthYear[1]!] ?? "01"}-01`
  return null
}

/**
 * A note is filed under a heading and carries its body below it. The heading is
 * the topic — it is indexed separately so a query that names it earns the
 * topic bonus — and the body is what the note actually says.
 */
function makeCandidate(heading: string | undefined, body: string, source: RecallSource, date: string | null, id?: string): Candidate | null {
  const cleaned = collapse([heading, body].filter(Boolean).join(" — "))
  if (!cleaned) return null
  const resolved = date ?? extractDate(cleaned)
  return {
    row: { date: resolved, source, text: cleaned.slice(0, 600), ...(id ? { id } : {}) },
    doc: {
      id: id ?? "",
      source: INDEX_SOURCE[source],
      ...(heading ? { topic: heading } : {}),
      date: resolved ?? "",
      text: body,
    },
  }
}

function markerCandidates(section: string, source: RecallSource): Candidate[] {
  const markers = [...section.matchAll(NOTE_MARKER)]
  if (markers.length === 0) return headingCandidates(section, source)
  const result: Candidate[] = []
  markers.forEach((marker, index) => {
    const start = (marker.index ?? 0) + marker[0].length
    const next = index + 1 < markers.length ? (markers[index + 1]!.index ?? section.length) : section.length
    const tail = section.slice(start, next)
    // A note's body ends where the next note begins, or where the next
    // heading begins, whichever comes first.
    const headingAt = tail.search(/^###\s+/m)
    const body = (headingAt >= 0 ? tail.slice(0, headingAt) : tail).trim()
    const before = section.slice(0, marker.index ?? 0)
    const headings = [...before.matchAll(/^###\s+(.+)$/gm)]
    const heading = headings.at(-1)?.[1]?.trim()
    const attrs = parseAttributes(marker[1] ?? "")
    const candidate = makeCandidate(heading, body, source, attrs.saved ?? attrs.date ?? null, attrs.id)
    if (candidate) result.push(candidate)
  })
  return result
}

function headingCandidates(section: string, source: RecallSource): Candidate[] {
  const parts = section.split(/^###\s+/m).map((part) => part.trim()).filter(Boolean)
  if (parts.length <= 1) {
    return section
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => makeCandidate(undefined, part, source, null))
      .filter((candidate): candidate is Candidate => candidate !== null)
  }
  return parts
    .map((part) => {
      const newline = part.indexOf("\n")
      const heading = newline >= 0 ? part.slice(0, newline).trim() : part.trim()
      const body = newline >= 0 ? part.slice(newline + 1).trim() : ""
      return makeCandidate(heading, body, source, null)
    })
    .filter((candidate): candidate is Candidate => candidate !== null)
}

function chronosCandidates(section: string): Candidate[] {
  return section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => makeCandidate(undefined, line.slice(2), "chronos", extractDate(line)))
    .filter((candidate): candidate is Candidate => candidate !== null)
}

function archiveCandidate(block: string): Candidate | null {
  // The first line is the block header "## <date> — <reason>"; the rest is
  // the note. The header is shown, but it is not the topic: an archived note
  // is filed under its date, and the reason says why it left the live notes.
  const newline = block.indexOf("\n")
  const header = newline >= 0 ? block.slice(0, newline).trim() : ""
  const body = (newline >= 0 ? block.slice(newline + 1) : block).trim()
  const cleaned = collapse([header, body].filter(Boolean).join(" — "))
  if (!cleaned) return null
  const resolved = extractDate(cleaned)
  return {
    row: { date: resolved, source: "archive", text: cleaned.slice(0, 600) },
    doc: {
      id: "",
      source: "archive",
      date: resolved ?? "",
      text: body,
    },
  }
}

function archiveCandidates(archive: string): Candidate[] {
  const withoutTitle = archive.replace(/^#\s+Archive:.*$/m, "").trim()
  if (!withoutTitle) return []
  return withoutTitle
    .split(/\n(?=##\s+)/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map(archiveCandidate)
    .filter((candidate): candidate is Candidate => candidate !== null)
}

/** Pure, read-only search over memory and archive text. */
export function recallText(input: RecallTextInput): RecallResult {
  const scopes = new Set(input.scopes && input.scopes.length > 0 ? input.scopes : ALL_SCOPES)
  const { sections } = splitMemory(input.memory)
  const candidates: Candidate[] = []
  if (scopes.has("notes")) candidates.push(...markerCandidates(sections.get("Notes") ?? "", "note"))
  if (scopes.has("open")) candidates.push(...markerCandidates(sections.get("Open items") ?? "", "note"))
  if (scopes.has("waiting")) candidates.push(...headingCandidates(sections.get("Waiting conversations") ?? "", "conversation"))
  if (scopes.has("chronos")) candidates.push(...chronosCandidates(sections.get("Chronos") ?? ""))
  if (scopes.has("archive")) candidates.push(...archiveCandidates(input.archive))

  // Entries without an id of their own (waiting, chronos, archive blocks) get
  // a positional one, so the index's tie-break stays deterministic.
  let synthesized = 0
  const rows = new Map<SearchDocument, RecallRow>()
  for (const candidate of candidates) {
    if (!candidate.doc.id) candidate.doc.id = `c-${String(synthesized++).padStart(4, "0")}`
    rows.set(candidate.doc, candidate.row)
  }

  const index = buildIndex(candidates.map((candidate) => candidate.doc))
  // Search every match, then apply the caller's limit: the total has to count
  // what matched, not what fit.
  const hits = search(index, input.query, { limit: candidates.length })
  const limit = Math.min(25, Math.max(1, input.limit ?? 10))
  return {
    name: input.name,
    query: input.query,
    rows: hits.slice(0, limit).map((hit) => rows.get(hit.doc)!),
    total: hits.length,
  }
}

async function readArchive(root: string, name: string): Promise<string> {
  try {
    return await readFile(expertPaths(root, name).archive, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""
    throw error
  }
}

/** Read-only recall for one expert. Missing archive files are treated as empty. */
export async function recallExpert(
  root: string,
  nameInput: string,
  query: string,
  options: RecallOptions = {},
): Promise<RecallResult> {
  const expert = await getExpert(root, nameInput)
  const archive = await readArchive(root, expert.name)
  return recallText({
    name: expert.name,
    query,
    memory: expert.memoryText,
    archive,
    ...(options.scopes ? { scopes: options.scopes } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  })
}