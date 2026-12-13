import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { writeFileAtomic } from "./atomic.js"
import { fingerprint } from "./events.js"
import type { ExpertPaths } from "./paths.js"

/**
 * Pre-apply snapshots (M4 history/undo).
 *
 * Before any lifecycle write touches `memory.md`, the current content is copied
 * into `<expert>/.history/<id>.md` and recorded in `.history/index.json` with
 * the fingerprints before and after the upcoming write. `/expert undo` replays
 * the newest snapshot only while the live memory still matches its `after`
 * fingerprint, so an undo can never silently drop newer edits.
 */

export interface SnapshotMeta {
  id: string
  name: string
  /** Lifecycle action that produced the change being snapshotted. */
  action: string
  created: string
  /** SHA-256 of the memory before the write (the snapshot content). */
  before: string
  /** SHA-256 of the memory the write produced. */
  after: string
  /** The archive lines the write added, so an undo can take them back out. */
  archiveAppend?: string
}

const INDEX_FILE = "index.json"
/** Keep the newest N snapshots per expert; older files are pruned on write. */
const MAX_SNAPSHOTS = 20

function historyDir(paths: ExpertPaths): string {
  return join(paths.dir, ".history")
}

function indexPath(paths: ExpertPaths): string {
  return join(historyDir(paths), INDEX_FILE)
}

function snapshotPath(paths: ExpertPaths, id: string): string {
  return join(historyDir(paths), `${id}.md`)
}

function newSnapshotId(action: string, name: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19)
  return `${action}-${name}-${stamp}-${randomBytes(3).toString("hex")}`
}

async function readIndex(paths: ExpertPaths): Promise<SnapshotMeta[]> {
  try {
    const parsed = JSON.parse(await readFile(indexPath(paths), "utf8")) as SnapshotMeta[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export async function listSnapshots(paths: ExpertPaths, name: string): Promise<SnapshotMeta[]> {
  const metas = await readIndex(paths)
  return metas
    .filter((meta) => meta.name === name)
    .sort((a, b) => a.created.localeCompare(b.created))
}

/**
 * Stores the current memory content as a snapshot and records the metadata.
 * Prunes the oldest snapshots beyond `MAX_SNAPSHOTS`.
 */
export async function takeSnapshot(
  paths: ExpertPaths,
  input: { name: string; action: string; content: string; after: string; archiveAppend?: string; now?: () => Date },
): Promise<SnapshotMeta> {
  const now = input.now ?? (() => new Date())
  const stamp = now().toISOString()
  const meta: SnapshotMeta = {
    id: newSnapshotId(input.action, input.name, new Date(stamp)),
    name: input.name,
    action: input.action,
    created: stamp,
    before: fingerprint(input.content),
    after: input.after,
    ...(input.archiveAppend ? { archiveAppend: input.archiveAppend } : {}),
  }
  await mkdir(historyDir(paths), { recursive: true, mode: 0o700 })
  await writeFile(snapshotPath(paths, meta.id), input.content, { mode: 0o600 })

  const metas = [...(await readIndex(paths)), meta]
  const kept = metas.slice(-MAX_SNAPSHOTS)
  for (const stale of metas.slice(0, metas.length - kept.length)) {
    await rm(snapshotPath(paths, stale.id), { force: true })
  }
  await writeFileAtomic(indexPath(paths), JSON.stringify(kept, null, 2), 0o600)
  return meta
}

export interface SnapshotRecord {
  meta: SnapshotMeta
  content: string
}

/** Reads one snapshot and verifies it still hashes to its recorded `before`. */
export async function readSnapshot(paths: ExpertPaths, id: string): Promise<SnapshotRecord> {
  const meta = (await readIndex(paths)).find((entry) => entry.id === id)
  if (!meta) throw new Error(`Unbekanntes Snapshot "${id}".`)
  let content: string
  try {
    content = await readFile(snapshotPath(paths, id), "utf8")
  } catch {
    throw new Error(`Snapshot-Datei für "${id}" fehlt.`)
  }
  if (fingerprint(content) !== meta.before) {
    throw new Error(`Snapshot "${id}" ist beschädigt (Fingerprint stimmt nicht).`)
  }
  return { meta, content }
}

/** Removes one snapshot (file + index entry) after a successful undo. */
export async function dropSnapshot(paths: ExpertPaths, id: string): Promise<void> {
  await rm(snapshotPath(paths, id), { force: true })
  const metas = await readIndex(paths)
  await writeFileAtomic(indexPath(paths), JSON.stringify(metas.filter((meta) => meta.id !== id), null, 2), 0o600)
}