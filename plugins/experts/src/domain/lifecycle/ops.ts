import { archiveBlock } from "../../storage/archive.js"
import {
  getSection,
  parseNotes,
  renderNotes,
  setSection,
  type NoteEntry,
} from "../../storage/memory.js"
import type { WorkerOp } from "../../prompts/worker.js"

export interface OpsResult {
  memory: string
  /** Human-readable log of what happened, one line per op. */
  applied: string[]
  warnings: string[]
  archiveBlocks: string[]
}

/**
 * The rules the ops live by. The one sentence the whole feature turns on:
 * Review makes notes shorter. The rule is source plus
 * `REVIEW_GROWTH_SLACK_CHARS`, so a genuine rewording is never refused over
 * punctuation and nothing longer than that ever passes.
 */
export const REVIEW_MAX_OPS = 24
export const REVIEW_MAX_TEXT_CHARS = 2000
export const REVIEW_GROWTH_SLACK_CHARS = 12
export const REVIEW_TOPIC_TITLE_MIN_CHARS = 2
export const REVIEW_TOPIC_TITLE_MAX_CHARS = 60
export const REVIEW_GROWTH_REFUSAL = "Review macht Notes kürzer"

function truncate(value: string, max = 80): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

/** The text a note may carry: long enough to say it, short enough to stay a note. */
function textShapeRefusal(text: string, label: string): string | null {
  if (text.length > REVIEW_MAX_TEXT_CHARS) {
    return `${label}: der Text ist ${text.length} Zeichen; eine Note ist höchstens ${REVIEW_MAX_TEXT_CHARS} Zeichen`
  }
  return null
}

/** The rule the feature turns on: what replaces may not grow past the slack. */
function growthRefusal(text: string, sourceChars: number, label: string): string | null {
  const limit = sourceChars + REVIEW_GROWTH_SLACK_CHARS
  if (text.length > limit) {
    return `${label}: ${REVIEW_GROWTH_REFUSAL} — der neue Text ist ${text.length} Zeichen lang gegenüber ${sourceChars}, die er ersetzt, und darf höchstens ${REVIEW_GROWTH_SLACK_CHARS} Zeichen länger sein; sag denselben Punkt in weniger Worten.`
  }
  return null
}

/** A topic title is words, not marks: no "#", no punctuation, and a length that fits. */
function topicTitleRefusal(title: string, label: string): string | null {
  if (/^#{1,6}\s/.test(title) || /^#{1,6}$/.test(title)) {
    return `${label}: gib den Topic-Titel ohne "#" Überschriftenzeichen an`
  }
  if (title.length < REVIEW_TOPIC_TITLE_MIN_CHARS || title.length > REVIEW_TOPIC_TITLE_MAX_CHARS) {
    return `${label}: ein Topic-Titel ist ${REVIEW_TOPIC_TITLE_MIN_CHARS}–${REVIEW_TOPIC_TITLE_MAX_CHARS} Zeichen; "${truncate(title, 40)}" ist ${title.length}`
  }
  if (/^[\s:]*$/.test(title)) {
    return `${label}: "${truncate(title, 40)}" ist Interpunktion, kein Topic-Titel`
  }
  return null
}

function nextNoteId(entries: readonly NoteEntry[]): string {
  let max = 0
  for (const entry of entries) {
    const match = entry.id.match(/^m-(\d+)$/)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `m-${max + 1}`
}

function toLines(text: string): string[] {
  const raw = text.split("\n").map((line) => line.trim()).filter(Boolean)
  if (raw.length === 0) return []
  return raw.map((line, index) => (index === 0 && !/^[*-]\s/.test(line) ? `- ${line}` : line))
}

function renderEntry(entry: NoteEntry): string {
  return [`### ${entry.topic || "Allgemein"}`, `<!-- e: id=${entry.id} -->`, ...entry.lines].join("\n")
}

function firstLine(entry: NoteEntry): string {
  return (entry.lines[0] ?? "").replace(/^[-*]\s*/, "").slice(0, 80)
}

/**
 * Applies worker ops to a working copy of `memory`. Never deletes: `drop`/`close`
 * move content to archive blocks; `update`/`supersede` keep the text within the
 * growth slack; more ops than the cap refuse the whole batch.
 */
export function applyOps(memory: string, ops: readonly WorkerOp[], today: string): OpsResult {
  let notes = parseNotes(getSection(memory, "Notes"))
  let open = parseNotes(getSection(memory, "Open items"))
  const applied: string[] = []
  const warnings: string[] = []
  const archiveBlocks: string[] = []

  if (ops.length > REVIEW_MAX_OPS) {
    warnings.push(
      `${ops.length} Operationen: es werden höchstens ${REVIEW_MAX_OPS} angewendet — räume nur auf, was wirklich zu lang ist, nicht jede Note.`,
    )
    return { memory, applied, warnings, archiveBlocks }
  }

  const find = (id: string): { entry: NoteEntry; list: NoteEntry[]; index: number } | undefined => {
    let index = notes.findIndex((entry) => entry.id === id)
    if (index !== -1) return { entry: notes[index]!, list: notes, index }
    index = open.findIndex((entry) => entry.id === id)
    if (index !== -1) return { entry: open[index]!, list: open, index }
    return undefined
  }

  for (const op of ops) {
    switch (op.op) {
      case "add": {
        const topic = op.topic?.trim() || "Allgemein"
        const next = toLines(op.text ?? "")
        const refusals = [
          textShapeRefusal(next.join("\n"), "add"),
          ...(op.topic?.trim() ? [topicTitleRefusal(op.topic.trim(), "add")] : []),
        ].filter((refusal): refusal is string => refusal !== null)
        if (refusals.length > 0) {
          warnings.push(...refusals)
          break
        }
        const id = nextNoteId(notes)
        const entry: NoteEntry = {
          topic,
          id,
          attrs: {
            kind: op.kind ?? "fact",
            saved: today,
            uses: "0",
            ...(op.pinned ? { pin: "true" } : {}),
          },
          lines: next,
        }
        notes = [...notes, entry]
        applied.push(`add ${id} (${topic})`)
        break
      }

      case "update": {
        const found = find(op.id!)
        if (!found) {
          warnings.push(`update: Note "${op.id}" nicht gefunden.`)
          break
        }
        const next = toLines(op.text ?? "")
        const refusals = [
          textShapeRefusal(next.join("\n"), `update ${op.id}`),
          growthRefusal(next.join("\n"), found.entry.lines.join("\n").length, `update ${op.id}`),
        ].filter((refusal): refusal is string => refusal !== null)
        if (refusals.length > 0) {
          warnings.push(...refusals)
          break
        }
        const replacement: NoteEntry = { ...found.entry, lines: next }
        found.list[found.index] = replacement
        applied.push(`update ${op.id}`)
        break
      }

      case "supersede": {
        const found = find(op.id!)
        const next = toLines(op.text ?? "")
        const refusals = [
          textShapeRefusal(next.join("\n"), `supersede ${op.id}`),
          ...(found
            ? [growthRefusal(next.join("\n"), found.entry.lines.join("\n").length, `supersede ${op.id}`)]
            : []),
          ...(op.topic?.trim() ? [topicTitleRefusal(op.topic.trim(), `supersede ${op.id}`)] : []),
        ].filter((refusal): refusal is string => refusal !== null)
        if (refusals.length > 0) {
          warnings.push(...refusals)
          break
        }
        if (found) {
          found.list.splice(found.index, 1)
          archiveBlocks.push(
            archiveBlock(op.reason ?? `abgelöst von neuer Note`, renderEntry(found.entry)),
          )
          applied.push(`supersede ${op.id}`)
        } else {
          warnings.push(`supersede: Note "${op.id}" nicht gefunden, nur add ausgeführt.`)
        }
        const id = nextNoteId(notes)
        const entry: NoteEntry = {
          topic: op.topic?.trim() || found?.entry.topic || "Allgemein",
          id,
          attrs: {
            kind: op.kind ?? found?.entry.attrs.kind ?? "fact",
            saved: today,
            uses: found?.entry.attrs.uses ?? "0",
            ...(op.pinned ?? isPinned(found?.entry) ? { pin: "true" } : {}),
          },
          lines: next,
        }
        notes = [...notes, entry]
        applied.push(`add ${id} (ersetzt ${op.id})`)
        break
      }

      case "close": {
        const found = find(op.id!)
        if (!found) {
          warnings.push(`close: "${op.id}" nicht gefunden.`)
          break
        }
        found.list.splice(found.index, 1)
        const reason = op.reason ?? `geschlossen: ${firstLine(found.entry)}`
        archiveBlocks.push(archiveBlock(reason, renderEntry(found.entry)))
        applied.push(`close ${op.id}`)
        break
      }

      case "drop":
      case "archive": {
        const found = find(op.id!)
        if (!found) {
          warnings.push(`${op.op}: "${op.id}" nicht gefunden.`)
          break
        }
        found.list.splice(found.index, 1)
        archiveBlocks.push(
          archiveBlock(op.reason ?? "vom Worker ins Archiv verschoben", renderEntry(found.entry)),
        )
        applied.push(`${op.op} ${op.id}`)
        break
      }
    }
  }

  let result = setSection(memory, "Notes", renderNotes(notes))
  result = setSection(result, "Open items", renderNotes(open))
  return { memory: result, applied, warnings, archiveBlocks }
}

function isPinned(entry: NoteEntry | undefined): boolean {
  if (!entry) return false
  const pin = (entry.attrs.pin ?? entry.attrs.pinned ?? "").toLowerCase()
  return pin === "true" || pin === "1" || pin === "yes"
}