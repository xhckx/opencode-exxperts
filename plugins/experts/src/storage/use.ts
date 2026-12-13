import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expertPaths } from "./paths.js"

// How often an expert's rows were actually used, kept OUTSIDE the memory file.
//
// A recall that returned a note is the one observable sign that the note is
// worth keeping. That count lives in a per-expert sidecar, never in
// `memory.md`: every write to the memory file is snapshotted, fingerprinted
// by undo and rebased by a Memorize, and a chat turn must not write memory. Use
// is use: an undo of a Memorize does not roll it back.
//
// The write is cheap on purpose and never in the way of a turn. A recall
// records what it showed into a per-expert buffer; the first record starts a
// short timer, later ones within it merge, and the timer writes once. The
// buffer is merged into whatever the file holds — hits add up, the later day
// wins — and the file is cut to a cap from its least recently used end. A file
// that cannot be read reads as no use and a write that fails is dropped: a
// counter is the one thing in this room that is allowed to be lost.

export interface UseRow {
  /** How many recalls returned this row. */
  hits: number
  /** YYYY-MM-DD of the last recall that returned it. */
  last: string
}

export interface UseRecord {
  /** By note id, e.g. "m-0031". */
  notes: Record<string, UseRow>
  /** By archive row id, e.g. "m-0012-v1" or "m-0012". */
  archive: Record<string, UseRow>
}

/** The sidecar's file name under the expert's `.use/` directory. */
export const USE_FILE = "use.json"
/** At most this many ids are kept; beyond it the least recently used go first on write. */
export const USE_MAX_IDS = 5_000

export function emptyUse(): UseRecord {
  return { notes: {}, archive: {} }
}

/** How long an expert's records are held for before one write takes them all. */
const USE_WRITE_DELAY_MS = 200
const USE_SCHEMA_VERSION = 1

type UseSource = "note" | "archive"
const USE_SOURCES: readonly UseSource[] = ["note", "archive"]

/** The file as it is on disk: the two maps under a version and a stamp. */
interface UseFile extends UseRecord {
  schemaVersion: typeof USE_SCHEMA_VERSION
  updatedAt: string
}

/** The records an expert has not written yet, and the timer that will write them. */
interface PendingUse {
  root: string
  name: string
  rows: UseRecord
  timer: ReturnType<typeof setTimeout> | null
}

const PENDING = new Map<string, PendingUse>()
let exitFlushRegistered = false

// The same id rule the room's other runtime sidecars apply, so an id that
// cannot name a directory can never name a file outside the room either.
const USE_ID = /^[a-zA-Z0-9_-]{1,160}$/

function useKey(root: string, name: string): string {
  return `${root}\n${name}`
}

function sidecarPath(root: string, name: string): string {
  return join(expertPaths(root, name).dir, ".use", USE_FILE)
}

// The day a recall is counted on, in the spelling every saved date in the
// memory file uses (`toISOString().slice(0, 10)`, the store's own isoDay), so
// a row's `last` and its `saved` sit on one calendar.
function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function isHits(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
}

/** One map off the disk, keeping only the rows that are rows. */
function readRows(value: unknown): Record<string, UseRow> {
  const rows: Record<string, UseRow> = {}
  if (!value || typeof value !== "object" || Array.isArray(value)) return rows
  for (const [id, row] of Object.entries(value as Record<string, unknown>)) {
    if (!row || typeof row !== "object") continue
    const { hits, last } = row as { hits?: unknown; last?: unknown }
    if (!isHits(hits) || !isDay(last)) continue
    rows[id] = { hits, last }
  }
  return rows
}

function parseUse(raw: string): UseRecord {
  const parsed = JSON.parse(raw) as { schemaVersion?: unknown; notes?: unknown; archive?: unknown } | null
  if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== USE_SCHEMA_VERSION) return emptyUse()
  return { notes: readRows(parsed.notes), archive: readRows(parsed.archive) }
}

/** Never throws: an absent, unreadable or malformed sidecar reads as no use. */
export function readUse(root: string, name: string): UseRecord {
  try {
    return readUseFile(sidecarPath(root, name))
  } catch {
    return emptyUse()
  }
}

function readUseFile(file: string): UseRecord {
  try {
    if (!existsSync(file)) return emptyUse()
    return parseUse(readFileSync(file, "utf8"))
  } catch {
    return emptyUse()
  }
}

function mapOf(use: UseRecord, source: UseSource): Record<string, UseRow> {
  return source === "note" ? use.notes : use.archive
}

/** One more hit for an id, on the later of its day and this one. */
function countInto(rows: Record<string, UseRow>, id: string, hits: number, day: string): void {
  const current = rows[id]
  rows[id] = current ? { hits: current.hits + hits, last: current.last > day ? current.last : day } : { hits, last: day }
}

/**
 * Records that a recall returned these rows. Coalesced: several calls for one
 * expert in quick succession produce one write. Never throws.
 */
export function recordUse(
  root: string,
  name: string,
  rows: ReadonlyArray<{ id: string; source: "note" | "archive" }>,
  options: { now?: Date } = {},
): void {
  try {
    const day = dayOf(options.now ?? new Date())
    // A conversation row, or anything else that is not a note or an archive
    // row, is not counted: the caller filters, and this is the second lock.
    const counted = rows.filter(
      (row) => USE_SOURCES.includes(row.source) && typeof row.id === "string" && USE_ID.test(row.id.trim()),
    )
    if (counted.length === 0) return
    const key = useKey(root, name)
    let pending = PENDING.get(key)
    if (!pending) {
      pending = { root, name, rows: emptyUse(), timer: null }
      PENDING.set(key, pending)
    }
    for (const row of counted) countInto(mapOf(pending.rows, row.source), row.id.trim(), 1, day)
    if (!pending.timer) {
      const timer = setTimeout(() => writePending(key), USE_WRITE_DELAY_MS)
      // The write is a courtesy to the next ranking, never a reason to keep
      // the process alive.
      timer.unref?.()
      pending.timer = timer
    }
    registerExitFlush()
  } catch {
    // A counter that could not be recorded is a counter that stays where it was.
  }
}

function registerExitFlush(): void {
  if (exitFlushRegistered) return
  exitFlushRegistered = true
  process.once("exit", () => {
    flushUse()
  })
}

/** Writes whatever is pending for the expert (or for every expert) now. For shutdown and tests. */
export function flushUse(name?: string): void {
  try {
    if (name === undefined) {
      for (const key of [...PENDING.keys()]) writePending(key)
      return
    }
    for (const [key, pending] of [...PENDING.entries()]) {
      if (pending.name === name) writePending(key)
    }
  } catch {
    // Nothing pending for an id that is not one; nothing to write.
  }
}

/** Takes an expert's buffer out of the map and writes it. Never throws. */
function writePending(key: string): void {
  const pending = PENDING.get(key)
  if (!pending) return
  PENDING.delete(key)
  if (pending.timer) clearTimeout(pending.timer)
  try {
    const file = sidecarPath(pending.root, pending.name)
    const merged = readUseFile(file)
    for (const source of USE_SOURCES) {
      const target = mapOf(merged, source)
      for (const [id, row] of Object.entries(mapOf(pending.rows, source))) countInto(target, id, row.hits, row.last)
    }
    trimToCap(merged)
    writeUseFile(file, {
      schemaVersion: USE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      notes: merged.notes,
      archive: merged.archive,
    })
  } catch {
    // A chat turn must never fail because a counter could not be written;
    // the records in this buffer are lost, and the next recall counts again.
  }
}

/**
 * Cuts the file to the cap from its least recently used end: the oldest day
 * first, and among one day the fewest hits. An id that was recorded always has
 * at least one hit, so "zero-hit" is not a class of its own here — the least
 * used of the least recent is simply the first to go.
 */
function trimToCap(use: UseRecord): void {
  const total = Object.keys(use.notes).length + Object.keys(use.archive).length
  if (total <= USE_MAX_IDS) return
  const ranked: { source: UseSource; id: string; row: UseRow }[] = []
  for (const source of USE_SOURCES) {
    for (const [id, row] of Object.entries(mapOf(use, source))) ranked.push({ source, id, row })
  }
  ranked.sort((a, b) => (a.row.last < b.row.last ? -1 : a.row.last > b.row.last ? 1 : a.row.hits - b.row.hits))
  for (const dropped of ranked.slice(0, total - USE_MAX_IDS)) delete mapOf(use, dropped.source)[dropped.id]
}

/** The house pattern: a temp file beside the target, then one rename. */
function writeUseFile(file: string, content: UseFile): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(tmp, JSON.stringify(content, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    // A half-written temp file is not left beside the sidecar.
    try {
      rmSync(tmp, { force: true })
    } catch {
      // The directory was the problem; there is nothing to remove.
    }
    throw error
  }
}