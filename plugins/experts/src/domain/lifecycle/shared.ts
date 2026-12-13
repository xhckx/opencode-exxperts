import type { ExpertOptions } from "../../options.js"
import type { GenerateText, ModelLike } from "../consult.js"
import { getExpert, type ExpertDetail } from "../registry.js"
import { appendArchive, readArchiveFile, removeArchiveBlocks } from "../../storage/archive.js"
import { appendEvent, fingerprint } from "../../storage/events.js"
import { writeFileAtomic } from "../../storage/atomic.js"
import { dropSnapshot, listSnapshots, readSnapshot, takeSnapshot } from "../../storage/history.js"
import { readMemory } from "../../storage/memory.js"
import { ExpertError, expertPaths, type ExpertPaths } from "../../storage/paths.js"
import {
  deleteProposal,
  findProposal,
  newProposalId,
  writeProposal,
  type ProposalAction,
  type ProposalRecord,
  type ProposalSummary,
  listProposals,
} from "../../storage/proposals.js"
import { withLock } from "../../storage/atomic.js"

export interface LifecycleDeps {
  root: string
  options: ExpertOptions
  generate: GenerateText
  sessionModel?: ModelLike | undefined
  now?: () => Date
}

export function nowDate(deps: LifecycleDeps): string {
  return (deps.now ?? (() => new Date()))().toISOString().slice(0, 10)
}

export function nowStamp(deps: LifecycleDeps): string {
  return (deps.now ?? (() => new Date()))().toISOString()
}

export interface LoadedExpert {
  detail: ExpertDetail
  paths: ExpertPaths
  memory: string
}

export async function loadExpert(root: string, nameInput: string): Promise<LoadedExpert> {
  const detail = await getExpert(root, nameInput)
  const paths = expertPaths(root, detail.name)
  const memory = await readMemory(paths.memory, detail.title)
  return { detail, paths, memory }
}

export interface SaveProposalInput {
  action: ProposalAction
  name: string
  summary: string
  memory: string
  archiveAppend: string
  baseFingerprint: string
  depth?: "wording" | "wording+archive"
}

export async function saveProposal(deps: LifecycleDeps, input: SaveProposalInput): Promise<ProposalRecord> {
  const record: ProposalRecord = {
    id: newProposalId(input.action, input.name, (deps.now ?? (() => new Date()))()),
    name: input.name,
    action: input.action,
    created: nowStamp(deps),
    baseFingerprint: input.baseFingerprint,
    summary: input.summary,
    memory: input.memory,
    archiveAppend: input.archiveAppend,
    ...(input.depth ? { depth: input.depth } : {}),
  }
  await writeProposal(deps.root, record)
  return record
}

export interface ApplyResult {
  proposalId: string
  name: string
  action: ProposalAction
  memoryWritten: boolean
  archivedBlocks: number
}

function splitArchiveBlocks(append: string): string[] {
  return append
    .split(/\n(?=##\s)/)
    .map((block) => block.trim())
    .filter(Boolean)
}

/**
 * Writes an approved proposal: fingerprint check → atomic memory write → archive
 * append → hash-chained event → proposal removal. Everything under the name lock.
 */
export async function applyProposal(deps: LifecycleDeps, proposalId: string): Promise<ApplyResult> {
  const record = await findProposal(deps.root, proposalId)
  const paths = expertPaths(deps.root, record.name)

  return withLock(paths.lock, async () => {
    const current = await readMemory(paths.memory, record.name)
    const before = fingerprint(current)
    if (before !== record.baseFingerprint) {
      throw new ExpertError(
        "stale",
        `Memory von "${record.name}" hat sich seit dem Vorschlag geändert. Erzeuge mit /expert ${record.action} ${record.name} einen neuen Vorschlag.`,
      )
    }

    let after = before
    const memoryWritten = record.memory !== current
    if (memoryWritten) {
      // Snapshot the pre-write state before the first byte changes (M4 history).
      await takeSnapshot(paths, {
        name: record.name,
        action: record.action,
        content: current,
        after: fingerprint(record.memory),
        ...(record.archiveAppend ? { archiveAppend: record.archiveAppend } : {}),
      })
      await writeFileAtomic(paths.memory, record.memory)
      after = fingerprint(record.memory)
    }

    const blocks = splitArchiveBlocks(record.archiveAppend)
    if (blocks.length > 0) await appendArchive(paths.archive, blocks)

    await appendEvent(paths.events, {
      type: `apply:${record.action}`,
      proposalId: record.id,
      detail: record.summary.slice(0, 300),
      memoryBefore: before,
      memoryAfter: after,
    })
    await deleteProposal(deps.root, record.name, record.id)

    return {
      proposalId: record.id,
      name: record.name,
      action: record.action,
      memoryWritten,
      archivedBlocks: blocks.length,
    }
  })
}

export async function rejectProposal(deps: LifecycleDeps, proposalId: string): Promise<{ proposalId: string; name: string }> {
  const record = await findProposal(deps.root, proposalId)
  await deleteProposal(deps.root, record.name, record.id)
  return { proposalId: record.id, name: record.name }
}

export interface UndoResult {
  name: string
  snapshotId: string
  restored: boolean
  /** Archive lines the undo took back out. */
  archiveBlocks: number
}

/**
 * Restores the memory to the state before the newest (or a named) snapshot and
 * takes the archive lines the proposal added back out. The live memory must
 * still match the snapshot's `after` fingerprint, so an undo can never silently
 * drop newer edits. The snapshot is consumed on success.
 */
export async function undo(deps: LifecycleDeps, name: string, snapshotId?: string): Promise<UndoResult> {
  const { detail, paths, memory } = await loadExpert(deps.root, name)
  return withLock(paths.lock, async () => {
    const metas = await listSnapshots(paths, detail.name)
    if (metas.length === 0) {
      throw new ExpertError("not-found", `Für "${detail.name}" sind keine Snapshots aufgezeichnet.`)
    }
    const target = snapshotId ? metas.find((meta) => meta.id === snapshotId) : metas[metas.length - 1]
    if (!target) {
      throw new ExpertError("not-found", `Snapshot "${snapshotId}" wurde nicht gefunden. Verfügbare Snapshots über /expert show einsehbar.`)
    }
    const { meta, content } = await readSnapshot(paths, target.id)
    if (fingerprint(memory) !== meta.after) {
      throw new ExpertError(
        "stale",
        `Das Memory von "${detail.name}" hat sich seit dem Snapshot ${target.id} geändert. Ein Undo würde neuere Änderungen überschreiben — bitte manuell prüfen.`,
      )
    }
    if (content === memory) {
      await dropSnapshot(paths, target.id)
      return { name: detail.name, snapshotId: target.id, restored: false, archiveBlocks: 0 }
    }
    await writeFileAtomic(paths.memory, content)
    const archiveBlocks = meta.archiveAppend
      ? await removeArchiveBlocks(paths.archive, splitArchiveBlocks(meta.archiveAppend))
      : 0
    await appendEvent(paths.events, {
      type: "undo",
      detail: `snapshot=${target.id} restore ${detail.name}`,
      memoryBefore: meta.after,
      memoryAfter: meta.before,
    })
    await dropSnapshot(paths, target.id)
    return { name: detail.name, snapshotId: target.id, restored: true, archiveBlocks }
  })
}

export async function snapshotSummary(deps: LifecycleDeps, name: string): Promise<string> {
  const { detail, paths } = await loadExpert(deps.root, name)
  const metas = await listSnapshots(paths, detail.name)
  if (metas.length === 0) return `Keine Snapshots für "${detail.name}".`
  const lines = metas.slice(-5).map((meta) => `  ${meta.id}  ${meta.action}·${meta.name}·${meta.created.slice(0, 16)}`)
  return [`Snapshots von "${detail.name}":`, ...lines].join("\n")
}

export async function proposalsFor(deps: LifecycleDeps, name?: string): Promise<ProposalSummary[]> {
  return listProposals(deps.root, name)
}

export async function archiveCurrent(deps: LifecycleDeps, name: string): Promise<string> {
  return readArchiveFile(expertPaths(deps.root, name).archive)
}

export { ExpertError }