import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"

export interface ExpertOptions {
  /** Absolute expert root. Each expert lives in `<root>/<name>/`. */
  root: string
  /** Soft token budget for Notes + Open items. */
  memoryBudgetTokens: number
  /** Hard cap on Waiting conversations before `remember` refuses. */
  waitingLimit: number
  /** Model used by consult/workers when an expert has no own model. */
  defaultModel: string | null
  /** Redact secrets before any model call. */
  redactSecrets: boolean
  /** User messages since the last remember before the hint appears; 0 disables it. */
  hintAfter: number
}

export const DEFAULTS = {
  root: "~/.local/share/opencode/experts",
  memoryBudgetTokens: 20_000,
  waitingLimit: 20,
  defaultModel: null,
  redactSecrets: true,
  hintAfter: 6,
} satisfies ExpertOptions

export function expandHome(input: string): string {
  if (input === "~") return homedir()
  if (input.startsWith("~/")) return join(homedir(), input.slice(2))
  return input
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.min(max, Math.max(min, n))
}

export function readOptions(raw: Readonly<Record<string, unknown>>): ExpertOptions {
  const root = typeof raw.root === "string" && raw.root.trim() ? expandHome(raw.root.trim()) : expandHome(DEFAULTS.root)
  const defaultModel =
    typeof raw.defaultModel === "string" && raw.defaultModel.trim() ? raw.defaultModel.trim() : DEFAULTS.defaultModel
  return {
    root: isAbsolute(root) ? resolve(root) : resolve(expandHome(root)),
    memoryBudgetTokens: clamp(raw.memoryBudgetTokens, 10_000, 80_000, DEFAULTS.memoryBudgetTokens),
    waitingLimit: clamp(raw.waitingLimit, 1, 200, DEFAULTS.waitingLimit),
    defaultModel,
    redactSecrets: typeof raw.redactSecrets === "boolean" ? raw.redactSecrets : DEFAULTS.redactSecrets,
    hintAfter: clamp(raw.hintAfter, 0, 100, DEFAULTS.hintAfter),
  }
}
