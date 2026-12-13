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

/** Appends blocks to `archive.md`. Nothing is ever deleted. */
export async function appendArchive(path: string, blocks: readonly string[]): Promise<void> {
  const clean = blocks.map((block) => block.trim()).filter(Boolean)
  if (clean.length === 0) return
  const current = await readArchiveFile(path)
  const head = current.replace(/\s*$/, "\n") || `# Archive\n`
  await writeFileAtomic(path, `${head}\n${clean.join("\n\n")}\n`, 0o600)
}
