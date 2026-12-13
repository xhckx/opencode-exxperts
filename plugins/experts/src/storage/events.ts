import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { writeFileAtomic } from "./atomic.js"

export interface ExpertEvent {
  type: string
  proposalId?: string
  detail?: string
  memoryBefore?: string
  memoryAfter?: string
}

/** SHA-256 over the full text; used for proposal staleness checks. */
export function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

function lastSha(eventsText: string): string {
  const matches = [...eventsText.matchAll(/\bsha=([0-9a-f]{16,64})\b/g)]
  return matches.at(-1)?.[1] ?? ""
}

/**
 * Appends one hash-chained line to `events.md`:
 * `- <ISO> type=… proposal=… detail="…" memoryBefore=… memoryAfter=… sha=…`
 * Returns the new short hash so callers can reference it.
 */
export async function appendEvent(eventsPath: string, event: ExpertEvent): Promise<string> {
  const current = await readFile(eventsPath, "utf8").catch(() => "")
  const parts = [new Date().toISOString(), `type=${event.type}`]
  if (event.proposalId) parts.push(`proposal=${event.proposalId}`)
  if (event.detail) parts.push(`detail=${JSON.stringify(event.detail)}`)
  if (event.memoryBefore) parts.push(`memoryBefore=${event.memoryBefore.slice(0, 16)}`)
  if (event.memoryAfter) parts.push(`memoryAfter=${event.memoryAfter.slice(0, 16)}`)

  const sha = fingerprint(`${lastSha(current)}\n${parts.join(" ")}`).slice(0, 16)
  const body = current.replace(/\s*$/, "\n") + `- ${parts.join(" ")} sha=${sha}\n`
  await writeFileAtomic(eventsPath, body, 0o600)
  return sha
}
