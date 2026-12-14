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

/**
 * The ops a pinned note refuses: a pinned note is the user's own and stays in
 * memory — it may be worded better, folded into another note or moved, and
 * nothing else. "drop" is the local alias of "archive", so the guard reads it
 * under that name.
 */
export const PIN_PROTECTED_OPS = ["archive", "close"] as const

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

/**
 * The removal guard, in the words the worker is given: a pinned note is the
 * user's own and stays in memory — it may be worded better, folded into
 * another note or moved, and nothing else.
 */
function pinnedRefusal(id: string): string {
  return `"${id}" ist gepinnt — eine gepinnte Note ist die eigene des Nutzers und bleibt im Memory; formuliere sie um, oder lass sie, wie sie ist.`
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
 * move content to archive blocks; `update`/`supersede`/`merge` keep the text
 * within the growth slack; `pin` stamps the pin on the marker and the removal
 * guard refuses `archive`/`close` on a pinned note; more ops than the cap
 * refuse the whole batch.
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
        if (isPinned(found.entry)) {
          warnings.push(pinnedRefusal(op.id!))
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
        if (isPinned(found.entry)) {
          warnings.push(pinnedRefusal(op.id!))
          break
        }
        found.list.splice(found.index, 1)
        archiveBlocks.push(
          archiveBlock(op.reason ?? "vom Worker ins Archiv verschoben", renderEntry(found.entry)),
        )
        applied.push(`${op.op} ${op.id}`)
        break
      }

      case "pin": {
        const found = find(op.id!)
        if (!found) {
          warnings.push(`pin: Note "${op.id}" nicht gefunden.`)
          break
        }
        const because = op.because?.trim() ?? ""
        if (!because) {
          warnings.push(
            'pin: es gehört ein "because" dazu — eine Zeile, warum diese Note nie aufgeräumt werden darf.',
          )
          break
        }
        found.entry.attrs = { ...found.entry.attrs, pin: "true" }
        applied.push(`pin ${op.id}`)
        break
      }

      case "merge": {
        const uniqueIds: string[] = []
        let duplicate: string | null = null
        for (const raw of op.ids ?? []) {
          const id = raw.trim()
          if (!id) continue
          if (uniqueIds.includes(id)) duplicate = id
          else uniqueIds.push(id)
        }
        const members: { entry: NoteEntry; list: NoteEntry[] }[] = []
        const missing: string[] = []
        for (const id of uniqueIds) {
          const found = find(id)
          if (found) members.push({ entry: found.entry, list: found.list })
          else missing.push(id)
        }
        const sections = new Set(members.map((member) => (member.list === notes ? "Notes" : "Open items")))
        const source = members.reduce((sum, member) => sum + member.entry.lines.join("\n").length, 0)
        const next = toLines(op.text ?? "")
        const refusals = [
          uniqueIds.length === 0 ? 'merge: es gehört mindestens eine Note in "ids" — nenne die zusammenzuführenden Notes.' : null,
          duplicate !== null
            ? `merge: die Note "${duplicate}" steht zweimal in "ids"; ein merge nennt jede Note genau einmal.`
            : null,
          ...missing.map((id) => `merge: Note "${id}" nicht gefunden.`),
          sections.size > 1
            ? `merge: ein merge verbindet nur Notes einer Sektion; diese liegen in ${[...sections].join(" und ")}.`
            : null,
          textShapeRefusal(next.join("\n"), "merge"),
          growthRefusal(next.join("\n"), source, "merge"),
        ].filter((refusal): refusal is string => refusal !== null)
        if (refusals.length > 0) {
          warnings.push(...refusals)
          break
        }
        const [survivorId, ...retiredIds] = uniqueIds
        const anyPinned = members.some((member) => isPinned(member.entry))
        const survivor = members[0]
        if (survivor) {
          survivor.entry.attrs = { ...survivor.entry.attrs, ...(anyPinned ? { pin: "true" } : {}) }
          survivor.entry.lines = next
        }
        for (const id of retiredIds) {
          const member = members.find((entry) => entry.entry.id === id)
          if (!member) continue
          const index = member.list.findIndex((entry) => entry.id === id)
          if (index !== -1) member.list.splice(index, 1)
          archiveBlocks.push(archiveBlock(`zusammengeführt in ${survivorId}`, renderEntry(member.entry)))
        }
        applied.push(`merge ${survivorId}${retiredIds.length > 0 ? ` (ersetzt ${retiredIds.join(", ")})` : ""}`)
        break
      }

      case "move": {
        const found = find(op.id!)
        if (!found) {
          warnings.push(`move: Note "${op.id}" nicht gefunden.`)
          break
        }
        const topic = op.topic?.trim() ?? ""
        if (!topic) {
          warnings.push('move: es gehört ein "topic" dazu — unter welches Thema soll die Note liegen?')
          break
        }
        if (found.entry.topic === topic) {
          warnings.push(`move: Note "${op.id}" liegt bereits unter "${topic}".`)
          break
        }
        const refusal = topicTitleRefusal(topic, `move ${op.id}`)
        if (refusal) {
          warnings.push(refusal)
          break
        }
        found.entry.topic = topic
        applied.push(`move ${op.id} (${topic})`)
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