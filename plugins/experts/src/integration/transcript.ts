export interface TranscriptEntry {
  role: "user" | "assistant"
  text: string
}

const SKIP_TYPES = new Set([
  "synthetic",
  "system",
  "skill",
  "shell",
  "compaction",
  "idle",
  "agent-switched",
  "model-switched",
  "location-switched",
])

function truncate(text: string, cap: number): string {
  const clean = text.replace(/\s+/g, " ").trim()
  if (clean.length <= cap) return clean
  return `${clean.slice(0, cap)} …[gekürzt]`
}

interface MessageLike {
  type?: string
  text?: string
  content?: Array<{ type?: string; text?: string }>
}

/**
 * Flattens `session.context()` output into capped user/assistant lines.
 * Tool calls, synthetic command output and system noise are skipped so the
 * worker sees the conversation, not the machinery.
 */
export function buildTranscript(messages: readonly unknown[], capPerMessage = 2_000): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  for (const raw of messages) {
    const message = raw as MessageLike
    const type = typeof message.type === "string" ? message.type : ""
    if (SKIP_TYPES.has(type)) continue

    if (type === "user" && typeof message.text === "string") {
      const text = truncate(message.text, capPerMessage)
      if (text) entries.push({ role: "user", text })
      continue
    }

    if (type === "assistant" && Array.isArray(message.content)) {
      const text = message.content
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text ?? "")
        .join("\n")
        .trim()
      const capped = truncate(text, capPerMessage)
      if (capped) entries.push({ role: "assistant", text: capped })
    }
  }
  return entries
}

/** Renders the transcript for a worker prompt with a global character budget. */
export function renderTranscript(entries: readonly TranscriptEntry[], budgetChars = 12_000): string {
  const lines: string[] = []
  let used = 0
  for (const entry of entries) {
    const line = `${entry.role === "user" ? "NUTZER" : "ASSISTENT"}: ${entry.text}`
    if (used + line.length > budgetChars) {
      lines.push("…[Ältere Nachrichten gekürzt]")
      break
    }
    lines.push(line)
    used += line.length + 1
  }
  return lines.join("\n") || "(leeres Transkript)"
}
