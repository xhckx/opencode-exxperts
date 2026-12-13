import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { writeFileAtomic } from "./atomic.js"
import { ExpertError, expertPaths, listNameDirs } from "./paths.js"

export type ProposalAction = "remember" | "memorize" | "review"

export interface ProposalRecord {
  id: string
  name: string
  action: ProposalAction
  created: string
  /** SHA-256 of the memory the worker saw; apply refuses when it changed. */
  baseFingerprint: string
  /** Human-readable change summary for the approval message. */
  summary: string
  /** Complete new `memory.md` content that apply would write. */
  memory: string
  /** Blocks to append to `archive.md`; empty when nothing is archived. */
  archiveAppend: string
  /** `review` only. */
  depth?: "wording" | "wording+archive"
}

export interface ProposalSummary {
  id: string
  name: string
  action: ProposalAction
  created: string
  summary: string
  depth?: "wording" | "wording+archive"
}

export function newProposalId(action: ProposalAction, name: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19)
  return `${action}-${name}-${stamp}-${randomBytes(3).toString("hex")}`
}

function pendingDir(root: string, name: string): string {
  return expertPaths(root, name).pending
}

export async function writeProposal(root: string, record: ProposalRecord): Promise<string> {
  const dir = pendingDir(root, record.name)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${record.id}.json`)
  await writeFileAtomic(path, JSON.stringify(record, null, 2), 0o600)
  return path
}

export async function readProposal(root: string, name: string, id: string): Promise<ProposalRecord> {
  const path = join(pendingDir(root, name), `${id}.json`)
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as ProposalRecord
    if (parsed.id !== id) throw new Error("id mismatch")
    return parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ExpertError("not-found", `Unbekanntes Proposal "${id}". Nutze /expert proposals.`)
    }
    throw new ExpertError("corrupt", `Proposal "${id}" ist beschädigt: ${(error as Error).message}`)
  }
}

/** Finds a proposal by id across all experts (ids embed the name). */
export async function findProposal(root: string, id: string): Promise<ProposalRecord> {
  for (const name of listNameDirs(root)) {
    try {
      return await readProposal(root, name, id)
    } catch (error) {
      if (error instanceof ExpertError && error.code === "not-found") continue
      throw error
    }
  }
  throw new ExpertError("not-found", `Unbekanntes Proposal "${id}". Nutze /expert proposals.`)
}

export async function listProposals(root: string, name?: string): Promise<ProposalSummary[]> {
  const names = name ? [name] : listNameDirs(root)
  const summaries: ProposalSummary[] = []
  for (const current of names) {
    const dir = pendingDir(root, current)
    let files: string[]
    try {
      files = await readdir(dir)
    } catch {
      continue
    }
    for (const file of files.filter((name) => name.endsWith(".json")).sort()) {
      try {
        const record = JSON.parse(await readFile(join(dir, file), "utf8")) as ProposalRecord
        summaries.push({
          id: record.id,
          name: record.name,
          action: record.action,
          created: record.created,
          summary: record.summary,
          ...(record.depth ? { depth: record.depth } : {}),
        })
      } catch {
        // Skip unreadable proposals; they stay on disk for manual inspection.
      }
    }
  }
  return summaries.sort((a, b) => a.created.localeCompare(b.created))
}

export async function deleteProposal(root: string, name: string, id: string): Promise<void> {
  await rm(join(pendingDir(root, name), `${id}.json`), { force: true })
}
