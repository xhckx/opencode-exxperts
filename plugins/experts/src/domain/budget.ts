import { archiveBlock } from "../storage/archive.js"
import {
  getSection,
  parseNotes,
  renderNotes,
  setSection,
  type NoteEntry,
} from "../storage/memory.js"

export const WEIGHTS = {
  kind: { practice: 4, fact: 3, event: 2, closed: 1 } as Record<string, number>,
  use: 3,
  recency: 2,
  size: 0.5,
} as const

const DAY_MS = 24 * 60 * 60 * 1000

function kindWeight(entry: NoteEntry): number {
  const kind = entry.attrs.kind ?? "fact"
  return WEIGHTS.kind[kind] ?? 3
}

function uses(entry: NoteEntry): number {
  const value = Number(entry.attrs.uses ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

function savedDate(entry: NoteEntry): number {
  const raw = entry.attrs.saved ?? ""
  const time = Date.parse(raw)
  return Number.isFinite(time) ? time : 0
}

function recency(entry: NoteEntry, now: number): number {
  const saved = savedDate(entry)
  if (!saved) return 0
  const days = Math.max(0, (now - saved) / DAY_MS)
  return Math.max(0, 1 - days / 365)
}

export function noteTokens(entry: NoteEntry): number {
  return Math.ceil(entry.lines.join("\n").length / 4)
}

/** Higher is more worth keeping. Pins and open items are handled separately. */
export function noteWorth(entry: NoteEntry, now = Date.now()): number {
  return (
    kindWeight(entry) +
    (WEIGHTS.use * Math.min(uses(entry), 7)) / 7 +
    WEIGHTS.recency * recency(entry, now) -
    WEIGHTS.size * noteTokens(entry)
  )
}

export function isPinned(entry: NoteEntry): boolean {
  const pin = (entry.attrs.pin ?? entry.attrs.pinned ?? "").toLowerCase()
  return pin === "true" || pin === "1" || pin === "yes"
}

export interface ArchivedNote {
  reason: string
  block: string
  id: string
}

export interface BudgetResult {
  text: string
  archived: ArchivedNote[]
  /** Tokens of Notes + Open items after the clamp. */
  tokens: number
}

function archiveReason(entry: NoteEntry): string {
  const saved = entry.attrs.saved ?? "unbekanntem Datum"
  const count = uses(entry)
  return `nicht berührt seit ${saved}, ${count}-mal abgerufen`
}

/**
 * Clamps Notes to `budgetTokens` by archiving the least worthwhile notes.
 * Pinned notes and everything outside Notes are never touched.
 */
export function applyBudget(memoryText: string, budgetTokens: number, now = Date.now()): BudgetResult {
  const section = getSection(memoryText, "Notes")
  const entries = parseNotes(section)
  const archived: ArchivedNote[] = []

  let total = entries.reduce((sum, entry) => sum + noteTokens(entry), 0)
  if (total <= budgetTokens || entries.length === 0) {
    return { text: memoryText, archived, tokens: total }
  }

  const removable = entries
    .map((entry, index) => ({ entry, index, worth: noteWorth(entry, now), tokens: noteTokens(entry) }))
    .filter((item) => !isPinned(item.entry))
    .sort((a, b) => a.worth - b.worth || b.tokens - a.tokens)

  const keep = new Set(entries.map((_, index) => index))
  for (const item of removable) {
    if (total <= budgetTokens) break
    keep.delete(item.index)
    total -= item.tokens
    const reason = archiveReason(item.entry)
    archived.push({
      id: item.entry.id,
      reason,
      block: archiveBlock(reason, [`### ${item.entry.topic}`, ...item.entry.lines].join("\n")),
    })
  }

  const survivors = entries.filter((_, index) => keep.has(index))
  return {
    text: setSection(memoryText, "Notes", renderNotes(survivors)),
    archived,
    tokens: total,
  }
}
