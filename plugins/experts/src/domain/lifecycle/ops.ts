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
 * move content to archive blocks, `update` refuses text growth.
 */
export function applyOps(memory: string, ops: readonly WorkerOp[], today: string): OpsResult {
  let notes = parseNotes(getSection(memory, "Notes"))
  let open = parseNotes(getSection(memory, "Open items"))
  const applied: string[] = []
  const warnings: string[] = []
  const archiveBlocks: string[] = []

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
        const id = nextNoteId(notes)
        const entry: NoteEntry = {
          topic: op.topic?.trim() || "Allgemein",
          id,
          attrs: {
            kind: op.kind ?? "fact",
            saved: today,
            uses: "0",
            ...(op.pinned ? { pin: "true" } : {}),
          },
          lines: toLines(op.text ?? ""),
        }
        notes = [...notes, entry]
        applied.push(`add ${id} (${entry.topic})`)
        break
      }

      case "update": {
        const found = find(op.id!)
        if (!found) {
          warnings.push(`update: Note "${op.id}" nicht gefunden.`)
          break
        }
        const next = toLines(op.text ?? "")
        const oldLength = found.entry.lines.join("\n").length
        const newLength = next.join("\n").length
        if (newLength > oldLength) {
          warnings.push(`update ${op.id}: Text würde wachsen (${oldLength}→${newLength}), übernommen als Altversion.`)
          break
        }
        const replacement: NoteEntry = { ...found.entry, lines: next }
        found.list[found.index] = replacement
        applied.push(`update ${op.id}`)
        break
      }

      case "supersede": {
        const found = find(op.id!)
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
          lines: toLines(op.text ?? ""),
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
