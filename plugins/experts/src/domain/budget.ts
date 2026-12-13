import { archiveBlock } from "../storage/archive.js"
import {
  getSection,
  parseNotes,
  renderNotes,
  setSection,
  type NoteEntry,
} from "../storage/memory.js"
import { emptyUse, type UseRecord } from "../storage/use.js"

/**
 * The upstream eviction model, ported exactly: how much a note is worth keeping.
 * A kind's weight is only the starting point; the use, the recency and the size
 * decide whether a note stays or goes to the archive.
 */
export const DEMOTION_SCORE = {
  practiceWeight: 3,
  factWeight: 1,
  eventWeight: 0,
  doneItemWeight: 0,
  useCap: 3,
  recencyWeight: 2,
  recencyHorizonDays: 365,
  sizeDivisor: 50,
  sizeCap: 4,
} as const

const MS_PER_DAY = 86_400_000

function dayNumber(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) return Number.NaN
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / MS_PER_DAY
}

function isoDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10)
}

function kindWeight(entry: NoteEntry): number {
  switch (entry.attrs.kind) {
    case "practice":
      return DEMOTION_SCORE.practiceWeight
    case "fact":
      return DEMOTION_SCORE.factWeight
    case "event":
      return DEMOTION_SCORE.eventWeight
    default:
      return DEMOTION_SCORE.doneItemWeight
  }
}

function markerUses(entry: NoteEntry): number {
  const value = Number(entry.attrs.uses ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** The on-disk declaration plus the live sidecar counter: both feeds count. */
function useCount(entry: NoteEntry, use: UseRecord): number {
  return markerUses(entry) + (use.notes[entry.id]?.hits ?? 0)
}

function savedDate(entry: NoteEntry): string {
  return entry.attrs.saved ?? "unbekanntem Datum"
}

export function noteTokens(entry: NoteEntry): number {
  return Math.ceil(entry.lines.join("\n").length / 4)
}

export function isPinned(entry: NoteEntry): boolean {
  const pin = (entry.attrs.pin ?? entry.attrs.pinned ?? "").toLowerCase()
  return pin === "true" || pin === "1" || pin === "yes"
}

/** The counting words for the use, in the local German wording. */
function useWords(count: number): string {
  if (count <= 0) return "nie abgerufen"
  if (count === 1) return "einmal abgerufen"
  if (count === 2) return "zweimal abgerufen"
  return `${count}-mal abgerufen`
}

export interface ArchivedNote {
  reason: string
  block: string
  id: string
}

export interface BudgetResult {
  text: string
  archived: ArchivedNote[]
  /** Tokens of the Notes section after the clamp. */
  tokens: number
}

interface Scored {
  entry: NoteEntry
  index: number
  tokens: number
  score: number
  reason: string
}

/**
 * The deciding terms, in the local German wording: the touched date first, then
 * the use. The local model carries a single date — the saved one — so the date
 * phrase always stands on its own, and the "oldest of its kind" nuance only
 * stands when the note was in fact recalled at least once.
 */
function archiveReason(entry: NoteEntry, input: { useCount: number; days: number; tokens: number; oldestOfKind: boolean }): string {
  const parts: string[] = []
  if (Number.isNaN(input.days)) parts.push("Datum unbekannt")
  else if (input.days > 30) parts.push(`nicht berührt seit ${savedDate(entry)}`)
  else if (input.days <= 0) parts.push("heute berührt")
  else if (input.days === 1) parts.push("gestern berührt")
  else parts.push(`vor ${input.days} Tagen berührt`)
  const words = useWords(input.useCount)
  parts.push(input.useCount > 0 && input.oldestOfKind ? `${words}, aber die älteste ihrer Art` : words)
  if (input.tokens >= 100) parts.push(`${input.tokens} Tokens`)
  return parts.join(", ")
}

/**
 * Clamps Notes to `budgetTokens` by archiving the least worthwhile notes.
 * Pinned notes and everything outside Notes are never touched. The ranking is
 * the upstream demotion order: lowest score first, a tie to the larger entry,
 * then the older saved-on, then the id; notes saved today go last.
 */
export function applyBudget(
  memoryText: string,
  budgetTokens: number,
  now = Date.now(),
  use: UseRecord = emptyUse(),
): BudgetResult {
  const section = getSection(memoryText, "Notes")
  const entries = parseNotes(section)
  const archived: ArchivedNote[] = []

  let total = entries.reduce((sum, entry) => sum + noteTokens(entry), 0)
  if (total <= budgetTokens || entries.length === 0) {
    return { text: memoryText, archived, tokens: total }
  }

  const today = isoDay(now)
  const todayNumber = dayNumber(today)

  const ranked = entries
    .map((entry, index) => {
      const tokens = noteTokens(entry)
      const saved = dayNumber(entry.attrs.saved ?? "")
      const days = Number.isNaN(saved) ? Number.NaN : Math.max(0, Math.round(todayNumber - saved))
      const count = useCount(entry, use)
      const useTerm = Math.min(DEMOTION_SCORE.useCap, Math.log2(1 + count))
      const recency = Number.isNaN(days)
        ? 0
        : DEMOTION_SCORE.recencyWeight * Math.max(0, 1 - days / DEMOTION_SCORE.recencyHorizonDays)
      const size = Math.min(DEMOTION_SCORE.sizeCap, tokens / DEMOTION_SCORE.sizeDivisor)
      return { entry, index, tokens, useCount: count, days, score: kindWeight(entry) + useTerm + recency - size }
    })
    .filter((item) => !isPinned(item.entry))
    .sort(
      (a, b) =>
        a.score - b.score ||
        b.tokens - a.tokens ||
        savedDate(a.entry).localeCompare(savedDate(b.entry)) ||
        a.entry.id.localeCompare(b.entry.id),
    )

  // "The oldest of its kind": a used note that leaves only because none of its
  // kind was touched longer ago.
  const firstOfKind = new Set<string>()
  const scored: Scored[] = ranked.map((item) => {
    const first = !firstOfKind.has(item.entry.attrs.kind ?? "")
    firstOfKind.add(item.entry.attrs.kind ?? "")
    const sameKindOlder = ranked.every(
      (other) => (other.entry.attrs.kind ?? "") !== (item.entry.attrs.kind ?? "") || !(other.days > item.days),
    )
    return {
      entry: item.entry,
      index: item.index,
      tokens: item.tokens,
      score: item.score,
      reason: archiveReason(item.entry, {
        useCount: item.useCount,
        days: item.days,
        tokens: item.tokens,
        oldestOfKind: first && item.days > 30 && sameKindOlder,
      }),
    }
  })

  // The demotion order: the lowest score first, and notes saved today go last,
  // leaving only when nothing else is left.
  const order = [
    ...scored.filter((item) => savedDate(item.entry) !== today),
    ...scored.filter((item) => savedDate(item.entry) === today),
  ]

  const keep = new Set(entries.map((_, index) => index))
  for (const item of order) {
    if (total <= budgetTokens) break
    keep.delete(item.index)
    total -= item.tokens
    archived.push({
      id: item.entry.id,
      reason: item.reason,
      block: archiveBlock(item.reason, [`### ${item.entry.topic}`, ...item.entry.lines].join("\n")),
    })
  }

  const survivors = entries.filter((_, index) => keep.has(index))
  return {
    text: setSection(memoryText, "Notes", renderNotes(survivors)),
    archived,
    tokens: total,
  }
}