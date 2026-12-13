import { readFile } from "node:fs/promises"
import { writeFileAtomic } from "./atomic.js"

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export async function readArchiveFile(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""
    throw error
  }
}

/** One archive entry: dated heading with the reason, then the archived content. */
export function archiveBlock(reason: string, content: string, date = today()): string {
  const cleanReason = reason.trim().replace(/\s+/g, " ") || "kein Grund angegeben"
  return `## ${date} — ${cleanReason}\n\n${content.trim()}`
}

/**
 * Appends blocks to `archive.md`. Append-only, with the one exception of undo:
 * the lines a proposal added are taken back out when that proposal is undone.
 */
export async function appendArchive(path: string, blocks: readonly string[]): Promise<void> {
  const clean = blocks.map((block) => block.trim()).filter(Boolean)
  if (clean.length === 0) return
  const current = await readArchiveFile(path)
  const head = current.replace(/\s*$/, "\n") || `# Archive\n`
  await writeFileAtomic(path, `${head}\n${clean.join("\n\n")}\n`, 0o600)
}

/**
 * Removes one occurrence of each block from `archive.md` and reports how many
 * were removed. Only ever called on the lines a snapshot recorded, so an undo
 * rolls back exactly what it added and never a line older.
 */
export async function removeArchiveBlocks(path: string, blocks: readonly string[]): Promise<number> {
  const clean = blocks.map((block) => block.trim()).filter(Boolean)
  if (clean.length === 0) return 0
  const current = await readArchiveFile(path)
  let text = current
  let removed = 0
  for (const block of clean) {
    const index = text.indexOf(block)
    if (index === -1) continue
    text = `${text.slice(0, index)}${text.slice(index + block.length)}`
    removed += 1
  }
  if (removed === 0) return 0
  await writeFileAtomic(path, `${text.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "\n")}`, 0o600)
  return removed
}
