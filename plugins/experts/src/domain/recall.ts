import { readFile } from "node:fs/promises"
import { splitMemory } from "../storage/memory.js"
import { expertPaths } from "../storage/paths.js"
import { getExpert } from "./registry.js"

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

export interface RecallResult {
  name: string
  query: string
  rows: RecallRow[]
  /** Number of entries that matched before the limit was applied. */
  total: number
}

interface Candidate {
  row: RecallRow
  normalized: string
  tokens: ReadonlySet<string>
}

const NOTE_MARKER = /<!--\s*e:\s*([^>]*)-->/g

const STOPWORDS = new Set([
  "aber", "alle", "allem", "allen", "aller", "alles", "als", "also", "am", "an", "ander", "andere",
  "anderem", "anderen", "anderer", "anderes", "anderm", "andern", "anderr", "anders", "auch", "auf",
  "aus", "bei", "beim", "bin", "bis", "bist", "da", "damit", "dann", "das", "dass", "dasselbe",
  "dazu", "dein", "deine", "dem", "den", "denn", "der", "des", "die", "dies", "diese", "diesem",
  "diesen", "dieser", "dieses", "doch", "dort", "du", "durch", "ein", "eine", "einem", "einen",
  "einer", "eines", "er", "es", "etwas", "für", "gegen", "gewesen", "hab", "habe", "haben", "hat",
  "hatte", "hatten", "hier", "hin", "hinter", "ich", "ihm", "ihn", "ihnen", "ihr", "ihre", "im",
  "in", "indem", "ins", "ist", "jede", "jedem", "jeden", "jeder", "jedes", "jene", "jenem", "jenen",
  "jener", "jenes", "kann", "kannst", "kein", "keine", "keinem", "keinen", "keiner", "keines",
  "können", "könnte", "machen", "man", "manche", "mein", "meine", "mich", "mir", "mit", "muss",
  "musste", "müssen", "nach", "nicht", "nichts", "noch", "nun", "nur", "ob", "oder", "ohne", "sehr",
  "sein", "seine", "seinem", "seinen", "seiner", "seines", "selbst", "sich", "sie", "sind", "so",
  "solche", "soll", "sollen", "sollte", "sondern", "um", "und", "uns", "unser", "unter", "vom",
  "von", "vor", "war", "waren", "warst", "was", "weg", "weil", "weiter", "welche", "welchem",
  "welchen", "welcher", "welches", "wenn", "werde", "werden", "wie", "wieder", "will", "wir",
  "wird", "wirst", "wo", "wollen", "wollte", "würde", "würden", "zu", "zum", "zur", "zwar",
  "zwischen", "the", "and", "are", "for", "from", "have", "has", "how", "into", "not", "that",
  "this", "was", "were", "what", "when", "where", "which", "who", "why", "with",
])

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

function stem(token: string): string {
  return token.length >= 5 ? token.slice(0, 5) : token
}

function tokenize(normalized: string, stopwords = false): string[] {
  const tokens = normalized.match(/[a-z0-9]+/g) ?? []
  return tokens.filter((token) => token.length > 1 && (!stopwords || !STOPWORDS.has(token))).map(stem)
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

function makeCandidate(text: string, source: RecallSource, date: string | null, id?: string): Candidate | null {
  const cleaned = collapse(text)
  if (!cleaned) return null
  const normalized = normalizeText(cleaned)
  const tokens = new Set(tokenize(normalized))
  if (tokens.size === 0) return null
  return { row: { date: date ?? extractDate(cleaned), source, text: cleaned.slice(0, 600), ...(id ? { id } : {}) }, normalized, tokens }
}

function markerCandidates(section: string, source: RecallSource): Candidate[] {
  const markers = [...section.matchAll(NOTE_MARKER)]
  if (markers.length === 0) return headingCandidates(section, source)
  const result: Candidate[] = []
  markers.forEach((marker, index) => {
    const start = (marker.index ?? 0) + marker[0].length
    const end = index + 1 < markers.length ? (markers[index + 1]!.index ?? section.length) : section.length
    const before = section.slice(0, marker.index ?? 0)
    const headings = [...before.matchAll(/^###\s+(.+)$/gm)]
    const heading = headings.at(-1)?.[1]?.trim()
    const attrs = parseAttributes(marker[1] ?? "")
    const body = section.slice(start, end).trim()
    const text = [heading, body].filter(Boolean).join(" — ")
    const candidate = makeCandidate(text, source, attrs.saved ?? attrs.date ?? null, attrs.id)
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
      .map((part) => makeCandidate(part, source, null))
      .filter((candidate): candidate is Candidate => candidate !== null)
  }
  return parts
    .map((part) => makeCandidate(part, source, null))
    .filter((candidate): candidate is Candidate => candidate !== null)
}

function chronosCandidates(section: string): Candidate[] {
  return section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => makeCandidate(line.slice(2), "chronos", extractDate(line)))
    .filter((candidate): candidate is Candidate => candidate !== null)
}

function archiveCandidates(archive: string): Candidate[] {
  const withoutTitle = archive.replace(/^#\s+Archive:.*$/m, "").trim()
  if (!withoutTitle) return []
  return withoutTitle
    .split(/\n(?=##\s+)/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => makeCandidate(part, "archive", null))
    .filter((candidate): candidate is Candidate => candidate !== null)
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

export interface RecallTextInput {
  name: string
  query: string
  memory: string
  archive: string
  scopes?: readonly RecallScope[]
  limit?: number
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

  const normalizedQuery = normalizeText(input.query).trim()
  const queryTokens = unique(tokenize(normalizedQuery, true))
  if (queryTokens.length === 0 || candidates.length === 0) {
    return { name: input.name, query: input.query, rows: [], total: 0 }
  }

  const documentFrequency = new Map<string, number>()
  for (const candidate of candidates) {
    for (const token of new Set(candidate.tokens)) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1)
    }
  }
  const idf = (token: string) => Math.log(1 + candidates.length / (1 + (documentFrequency.get(token) ?? 0)))

  const scored = candidates
    .map((candidate) => {
      let matched = 0
      let score = 0
      for (const token of queryTokens) {
        if (!candidate.tokens.has(token)) continue
        matched += 1
        score += idf(token)
      }
      if (matched === 0) return { candidate, score: 0 }
      score *= 1 + matched / queryTokens.length
      if (normalizedQuery.length > 2 && candidate.normalized.includes(normalizedQuery)) score += 2
      return { candidate, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || (b.candidate.row.date ?? "").localeCompare(a.candidate.row.date ?? ""))

  const limit = Math.min(25, Math.max(1, input.limit ?? 10))
  return {
    name: input.name,
    query: input.query,
    rows: scored.slice(0, limit).map((entry) => entry.candidate.row),
    total: scored.length,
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
