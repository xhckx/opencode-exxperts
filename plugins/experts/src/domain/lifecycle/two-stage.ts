// Two-stage remember: how a long transcript is cut into parts, what each part,
// the verbatim tail and the entry itself are asked to be. This module only
// plans and measures; remember.ts runs the calls.

import { estimateTokens } from "../../storage/memory.js"
import { rememberPartPrompt, rememberFinalPrompt } from "../../prompts/worker.js"
// NOTE: prompts/worker.ts imports the density/target functions and types below;
// this module imports the prompt builders above. Both sides use each other only
// inside function bodies, never at module evaluation, so the cycle is safe.

export type TwoStageDensity = "compact" | "standard" | "rich"

export interface RememberItem {
  role: "user" | "assistant"
  text: string
}

export interface RememberContext {
  title: string
  density: TwoStageDensity
  memory: string
  steering?: string | undefined
}

export interface RememberStretch {
  items: RememberItem[]
}

export interface RememberUnit {
  items: RememberItem[]
  tokens: number
  startsTurn: boolean
}

export interface RememberPartsPlan {
  parts: RememberStretch[]
  tail: RememberStretch
  /** Parts read by stage A, plus one for the verbatim end when it holds anything. */
  readCount: number
  budget: number
  partContentTokens: number
  tailTokens: number
}

/** The largest share of the budget the verbatim end of the conversation may take. */
export const REMEMBER_TAIL_SHARE = 0.3
/** The share of the budget kept free under stage B, for the estimator's error. */
export const REMEMBER_MARGIN_SHARE = 0.1
/** What one part's notes are asked to stay under, and what the plan reserves for them in stage B. */
export const REMEMBER_PART_NOTE_CEILING_TOKENS = 1_500
/** Parts read at the same time. */
export const REMEMBER_PART_PARALLELISM = 3
/** Tokens the entry's ceiling grows by for every part beyond the first. */
export const REMEMBER_CEILING_STEP_TOKENS = 250
/** How many times a refused stretch is halved: quarters at most. */
export const REMEMBER_SPLIT_DEPTH = 2

const VERY_SHORT_SESSION_TRANSCRIPT_EST_TOKENS = 375
const SHORT_SESSION_TRANSCRIPT_EST_TOKENS = 750
const KEEP_CONTENT_MIN_WORDS = 4
const NOTE_FRAME = 40

export class RememberTooLargeError extends Error {
  readonly statusCode = 413
  constructor(message: string) {
    super(message)
    this.name = "RememberTooLargeError"
  }
}

/** The sentence a Remember gets when the memory model's window cannot hold even the notes. */
export function rememberWindowTooSmallMessage(model: { provider: string; model: string; label?: string }): string {
  const name = model.label ? `${model.model} (${model.label})` : model.model
  const label = name ? `für das Memory-Modell ${name}` : "für dieses Memory-Modell"
  return `Dieses Gespräch ist ${label} zu lang, um es neben dem Memory des Experten zu verdichten, auch nicht in Teilen. Wähle ein Memory-Modell, das mehr auf einmal lesen kann. Nichts wurde gespeichert.`
}

/** The sentence a Remember gets when the model's reply to part of the conversation is cut before its first line at every size. */
export function rememberNoLineMessage(model: { provider: string; model: string; label?: string }): string {
  const name = model.label ? `${model.model} (${model.label})` : model.model
  const label = name ? `Das Memory-Modell ${name}` : "Das Memory-Modell"
  return `${label} konnte keine Notizen für einen Teil dieses Gesprächs schreiben. Wähle ein anderes Memory-Modell. Nichts wurde gespeichert.`
}

// --- The words a part read is asked for ---------------------------------------

export function itemsTokens(items: readonly RememberItem[]): number {
  return items.reduce((sum, item) => sum + estimateTokens(`${item.role}: ${item.text}`) + 2, 0)
}

function renderItem(item: RememberItem): string {
  const line = `${item.role === "user" ? "NUTZER" : "ASSISTENT"}: ${item.text}`
  return line
}

function renderItems(items: readonly RememberItem[]): string {
  return items.map(renderItem).join("\n")
}

export interface RememberPartsOptions {
  maxPartTokens?: number
  maxTailTokens?: number
}

/**
 * A text split at paragraph ends into pieces of at most `maxChars`; a paragraph
 * longer than that on its own is cut where the limit falls, because there is
 * nothing smaller to cut at.
 */
export function splitTextAtParagraphs(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const pieces: string[] = []
  let current = ""
  for (const paragraph of text.split(/\n\n+/)) {
    const candidate = current ? `${current}\n\n${paragraph}` : paragraph
    if (candidate.length <= maxChars) {
      current = candidate
      continue
    }
    if (current) pieces.push(current)
    current = ""
    let rest = paragraph
    while (rest.length > maxChars) {
      pieces.push(rest.slice(0, maxChars))
      rest = rest.slice(maxChars)
    }
    current = rest
  }
  if (current) pieces.push(current)
  return pieces
}

/**
 * Units packed into parts of at most `maxTokens`, a new part starting at a user
 * turn whenever the current one is full.
 */
export function packParts(units: readonly RememberUnit[], maxTokens: number): RememberStretch[] {
  const turns: RememberUnit[][] = []
  for (const unit of units) {
    if (unit.startsTurn || turns.length === 0) turns.push([unit])
    else turns[turns.length - 1]!.push(unit)
  }
  const parts: RememberStretch[] = []
  let current: RememberUnit[] = []
  let currentTokens = 0
  const close = () => {
    if (current.length === 0) return
    parts.push({ items: current.flatMap((unit) => unit.items) })
    current = []
    currentTokens = 0
  }
  const add = (unit: RememberUnit) => {
    if (currentTokens + unit.tokens > maxTokens) close()
    current.push(unit)
    currentTokens += unit.tokens
  }
  for (const turn of turns) {
    const turnTokens = turn.reduce((sum, unit) => sum + unit.tokens, 0)
    if (currentTokens + turnTokens <= maxTokens) {
      for (const unit of turn) add(unit)
      continue
    }
    close()
    if (turnTokens <= maxTokens) {
      for (const unit of turn) add(unit)
      continue
    }
    // A turn larger than a part: its units, and a unit larger than a part
    // split into pieces, packed in order.
    for (const unit of turn) {
      for (const piece of unit.tokens <= maxTokens ? [unit] : splitUnit(unit, maxTokens)) add(piece)
    }
  }
  close()
  return parts
}

/** A unit too large for one part, as pieces that each fit; the pieces keep their order. */
function splitUnit(unit: RememberUnit, maxTokens: number): RememberUnit[] {
  const pieces: RememberUnit[] = []
  const text = unit.items.map((item) => item.text).join("\n\n")
  const maxChars = Math.max(1_000, (maxTokens - NOTE_FRAME) * 4)
  const texts = splitTextAtParagraphs(text, maxChars)
  texts.forEach((text, index) => {
    const piece: RememberUnit = {
      items: [{ role: index === 0 ? "user" : "assistant", text: `${text}\n\n[message continues: piece ${index + 1} of ${texts.length}]` }],
      tokens: estimateTokens(text) + 2,
      startsTurn: index === 0 && unit.startsTurn,
    }
    pieces.push(piece)
  })
  return pieces
}

/**
 * The newest units whose total stays under `maxTokens`, never splitting a unit.
 * Returns the index of the first unit of the tail.
 */
export function pickTail(units: readonly RememberUnit[], maxTokens: number): number {
  let tokens = 0
  let start = units.length
  while (start > 0 && tokens + units[start - 1]!.tokens <= maxTokens) {
    start -= 1
    tokens += units[start]!.tokens
  }
  return start
}

/**
 * A stretch cut in two halves of about the same size, at a unit boundary when
 * it has more than one unit, else at a paragraph end. Null when it cannot be
 * cut (one short item).
 */
export function splitRememberStretch(stretch: RememberStretch): [RememberStretch, RememberStretch] | null {
  const units = unitsOf(stretch.items)
  if (units.length < 2) return null
  const total = units.reduce((sum, unit) => sum + unit.tokens, 0)
  let cut = 1
  let tokens = units[0]!.tokens
  while (cut < units.length - 1 && tokens + units[cut]!.tokens <= total / 2) {
    tokens += units[cut]!.tokens
    cut += 1
  }
  const half = (from: readonly RememberUnit[]): RememberStretch => ({ items: from.flatMap((unit) => unit.items) })
  return [half(units.slice(0, cut)), half(units.slice(cut))]
}

/**
 * The units a stretch is cut into, one per message, each knowing its token count
 * and whether it starts a turn.
 */
export function unitsOf(items: readonly RememberItem[]): RememberUnit[] {
  const units: RememberUnit[] = []
  items.forEach((item, index) => {
    const previous = units[units.length - 1]
    const tokens = estimateTokens(renderItem(item)) + 2
    if (previous && !item.role.startsWith("user") && previous.items.length > 0 && !previous.startsTurn) {
      // An assistant message following a user message joins the current unit.
      previous.items.push(item)
      previous.tokens += tokens
      return
    }
    units.push({ items: [item], tokens, startsTurn: item.role === "user" })
  })
  return units
}

// --- Density targets ----------------------------------------------------------

export function baseDensityTarget(density: TwoStageDensity): { min?: number; max: number } {
  if (density === "compact") return { max: 200 }
  if (density === "rich") return { min: 500, max: 900 }
  return { min: 200, max: 500 }
}

export function effectiveDensityTarget(density: TwoStageDensity, transcriptEstimatedTokens: number): { targetTokens: { min?: number; max: number }; shortSessionMode: "none" | "short" | "very-short" } {
  const base = baseDensityTarget(density)
  if (transcriptEstimatedTokens <= VERY_SHORT_SESSION_TRANSCRIPT_EST_TOKENS) return { targetTokens: { max: Math.min(base.max, 120) }, shortSessionMode: "very-short" }
  if (transcriptEstimatedTokens <= SHORT_SESSION_TRANSCRIPT_EST_TOKENS) return { targetTokens: { max: Math.min(base.max, 180) }, shortSessionMode: "short" }
  return { targetTokens: base, shortSessionMode: "none" }
}

export function densityDescription(density: TwoStageDensity, targetTokens: { min?: number; max: number }, shortSessionMode: "none" | "short" | "very-short"): string {
  const base =
    density === "compact"
      ? "Der Nutzer hat kompakte Dichte gewählt. Nur die signalstarken Deltas, Entscheidungen und geparkten Kontext behalten."
      : density === "rich"
        ? "Der Nutzer hat reiche Dichte gewählt. Eine vollständigere Spur, strategische Nuancen, wichtige Entscheidungen und geparkte Fadengedächtnisse für eine komplexe Session behalten."
        : "Der Nutzer hat Standard-Dichte gewählt. Die Session-Spur, wichtige State-Deltas, wichtige Entscheidungen und genug geparkten Kontext behalten, um wieder einzusteigen."
  const target = targetTokens.min == null ? `Effektives Ziel: <${targetTokens.max} Tokens.` : `Effektives Ziel: ${targetTokens.min}–${targetTokens.max} Tokens.`
  if (shortSessionMode === "very-short") {
    return `${base} ${target}\n\nDie Kompaktierung einer kurzen Session ist aktiv und überschreibt die gewählte Dichte. Das Transkript ist sehr kurz, also nutze den verfügbaren Budget nicht einfach aus. Alle generierten Felder bleiben unter etwa 90 semantischen Tokens. ARC: max. 18 Wörter. BODY: max. 45 Wörter, preferably one sentence or two tight bullets. PARKED: write exactly "None" unless there is a real unresolved thread. Must-keep material remains exempt from these caps.`
  }
  if (shortSessionMode === "short") {
    return `${base} ${target}\n\nDie Kompaktierung einer kurzen Session ist aktiv und überschreibt die gewählte Dichte. Das Transkript ist kurz, also nur dauerhaften Signalwert und keine Erklärungen. Alle generierten Felder bleiben unter etwa 140 semantischen Tokens. ARC: max. 22 Wörter. BODY: max. 70 Wörter, max. drei knappe bullets. PARKED: write exactly "None" unless there is a real unresolved thread. Must-keep material remains exempt from these caps.`
  }
  return `${base} ${target}`
}

/** The entry's size target on the multi-part path: the base target, 250 tokens more per read beyond the first, at most twice the base. */
export function rememberPartsTargetTokens(density: TwoStageDensity, readCount: number): { min?: number; max: number } {
  const base = baseDensityTarget(density)
  const max = Math.min(base.max * 2, base.max + REMEMBER_CEILING_STEP_TOKENS * Math.max(0, readCount - 1))
  return { ...(base.min != null ? { min: base.min } : {}), max }
}

// --- The must-keep rules -------------------------------------------------------

/** A line as a whole, for comparing: no bullet, no must-keep mark, no closing punctuation. */
function comparableLine(text: string): string {
  return comparable(text.replace(/^\s*[-*•]\s+/, "").replace(/\*\*must-keep\*\*\s*/gi, "").trim()).replace(/[\s.,;:!?]+$/, "")
}

/** Words compared as the person would read them: one case, straight quotes, single spaces. */
function comparable(text: string): string {
  return text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ")
}

/** The keep-requests the notes quote that the entry's BODY does not hold, as their note lines, each once. */
export function missingKeepRequests(notes: readonly string[], body: string): string[] {
  const held = comparable(body)
  const lines = new Set(body.split(/\r?\n/).map(comparableLine).filter(Boolean))
  const missing: string[] = []
  const seen = new Set<string>()
  for (const note of notes) {
    for (const raw of note.split(/\r?\n/)) {
      const match = /^\s*[-*•]\s+["\u201c](.+?)["\u201d]\s*:\s*(\S.*)$/.exec(raw)
      if (!match) continue
      const request = comparable(match[1]!.trim())
      const content = comparableLine(match[2]!)
      const contentHeld = lines.has(content) || (content.split(" ").length >= KEEP_CONTENT_MIN_WORDS && held.includes(content))
      if (!request || seen.has(request) || held.includes(request) || contentHeld) continue
      seen.add(request)
      missing.push(raw.trim().replace(/^[*•]\s+/, "- ").replace(/<!--|-->/g, ""))
    }
  }
  return missing
}

/** The must-keep items one part's notes hold: the bullets under MUST-KEEP, None counting as none. */
export function countPartNoteMustKeeps(note: string): number {
  const match = /^\s*MUST-KEEP\s*:\s*$([\s\S]*?)(?=^\s*[A-Z][A-Z ]+:\s*$|(?![\s\S]))/m.exec(note)
  if (!match) return 0
  return match[1]!.split(/\r?\n/).filter((line) => /^\s*[-*•]\s+\S/.test(line) && !/^\s*[-*•]\s+none\.?\s*$/i.test(line)).length
}

/** The must-keep markers the entry's BODY carries. */
export function countBodyMustKeeps(body: string): number {
  return (body.match(/must-keep/gi) ?? []).length
}

// --- The plan ------------------------------------------------------------------

/**
 * Where the conversation is cut. The verbatim end takes at most 30 percent of
 * the budget and never more than what is left after the notes, the memory, the
 * steering, a note per part and a 10 percent margin; the rest is cut into parts
 * no larger than the quality cap allows. Taking room from the end can add a
 * part, so the plan settles in a few rounds. Throws the plain sentence when the
 * notes alone do not fit.
 */
export function planRememberParts(context: RememberContext, items: readonly RememberItem[], budget: number, options: RememberPartsOptions = {}): RememberPartsPlan {
  const units = unitsOf(items)
  const empty: RememberStretch = { items: [] }
  const finalOverhead = estimateTokens(
    rememberFinalPrompt({
      context,
      notes: [],
      parts: [],
      tail: empty,
      readCount: 2,
    }).prompt,
  )
  const noteFrame = NOTE_FRAME
  const partOverhead =
    estimateTokens(
      rememberPartPrompt({
        context,
        items: [],
        partNumber: 1,
        partCount: 1,
      }),
    ) + REMEMBER_PART_NOTE_CEILING_TOKENS
  const capContentTokens = budget - partOverhead
  if (capContentTokens < 1_000) throw new RememberTooLargeError(rememberWindowTooSmallMessage({ provider: "", model: "memory", label: undefined }))
  // A refused or too-long single pass is read again in smaller parts (at most
  // half the transcript), however short it is, so the end cannot hold it all.
  const readTokens = units.reduce((sum, unit) => sum + unit.tokens, 0)
  const askedPartTokens = Math.max(200, options.maxPartTokens ?? 0)
  const partContentTokens = options.maxPartTokens ? Math.min(capContentTokens, askedPartTokens < readTokens ? askedPartTokens : Math.ceil(readTokens / 2)) : capContentTokens
  const margin = Math.floor(budget * REMEMBER_MARGIN_SHARE)
  // The verbatim end is never larger than a part: otherwise a conversation just
  // over a part would fit the end whole and leave no part to read.
  const tailCap = Math.min(Math.floor(budget * REMEMBER_TAIL_SHARE), partContentTokens, options.maxTailTokens ?? Number.POSITIVE_INFINITY)
  let tailBudget = tailCap
  for (let round = 0; round < 8; round++) {
    const tailStart = pickTail(units, Math.max(0, tailBudget))
    const parts = packParts(units.slice(0, tailStart), partContentTokens)
    const left = budget - finalOverhead - margin - parts.length * (REMEMBER_PART_NOTE_CEILING_TOKENS + noteFrame)
    if (left < 0 || parts.length === 0) throw new RememberTooLargeError(rememberWindowTooSmallMessage({ provider: "", model: "memory", label: undefined }))
    const allowed = Math.min(tailCap, left)
    const tailUnits = units.slice(tailStart)
    const tailTokens = tailUnits.reduce((sum, unit) => sum + unit.tokens, 0)
    if (tailTokens <= allowed) {
      const tail: RememberStretch = { items: tailUnits.flatMap((unit) => unit.items) }
      return { parts, tail, readCount: parts.length + (tail.items.length > 0 ? 1 : 0), budget, partContentTokens, tailTokens }
    }
    tailBudget = allowed
  }
  throw new RememberTooLargeError(rememberWindowTooSmallMessage({ provider: "", model: "memory", label: undefined }))
}