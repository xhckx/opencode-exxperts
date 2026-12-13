import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expertPaths } from "./paths.js"
import { memoryStats } from "./memory.js"

// The per-expert maintenance preferences, kept OUTSIDE the memory file.
//
// The budget is the one number every lifecycle flow needs before it writes: a
// Memorize, a consult and a status line all read it first. The settings file
// answers that question once: an expert whose budget was never set starts at the
// default, and the first read raises it to the expert's own size plus a quarter,
// so the first Memorize does not archive most notes. An expert whose budget was
// set explicitly keeps what it has, and either way the question is asked exactly
// once. What the settings file cannot do, the memory file never does: settle
// writes settings, never `memory.md`.

export interface MaintenanceSettings {
  schemaVersion: 1
  /** The expert's memory budget in tokens. */
  memoryBudgetTokens: number
  /** Whether the budget has met the expert's own memory file once. */
  memoryBudgetSettled: boolean
  /** The budget the settle chose, absent when the settle left the budget alone. */
  memoryBudgetSettledTo?: number
  updatedAt: string
}

export interface BudgetSettlement {
  /** True only when the budget moved. */
  settled: boolean
  from: number
  to: number
}

/** The settings file's name under the expert's `.settings/` directory. */
export const MAINTENANCE_FILE = "maintenance.json"

export const MEMORY_BUDGET_MIN_TOKENS = 10_000
export const MEMORY_BUDGET_MAX_TOKENS = 80_000
export const MEMORY_BUDGET_DEFAULT_TOKENS = 20_000

const DEFAULT_SETTINGS: MaintenanceSettings = {
  schemaVersion: 1,
  memoryBudgetTokens: MEMORY_BUDGET_DEFAULT_TOKENS,
  memoryBudgetSettled: false,
  updatedAt: "",
}

export function maintenancePath(root: string, name: string): string {
  return join(expertPaths(root, name).dir, ".settings", MAINTENANCE_FILE)
}

// READ path only: a hand-edited or older file must still yield a usable budget.
function clampBudget(value: unknown): number {
  const num = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : MEMORY_BUDGET_DEFAULT_TOKENS
  return Math.min(MEMORY_BUDGET_MAX_TOKENS, Math.max(MEMORY_BUDGET_MIN_TOKENS, num))
}

// WRITE path: a budget outside the range is refused, never quietly clamped.
function assertBudgetInRange(value: number): number {
  const num = Math.round(value)
  if (num < MEMORY_BUDGET_MIN_TOKENS || num > MEMORY_BUDGET_MAX_TOKENS) {
    throw new Error(`The memory budget must be between ${MEMORY_BUDGET_MIN_TOKENS} and ${MEMORY_BUDGET_MAX_TOKENS} tokens.`)
  }
  return num
}

function readSettings(file: string): MaintenanceSettings {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    if (!raw || typeof raw !== "object" || raw.schemaVersion !== 1) return { ...DEFAULT_SETTINGS }
    return {
      schemaVersion: 1,
      memoryBudgetTokens: clampBudget(raw.memoryBudgetTokens),
      memoryBudgetSettled: raw.memoryBudgetSettled === true,
      ...(typeof raw.memoryBudgetSettledTo === "number" && Number.isFinite(raw.memoryBudgetSettledTo)
        ? { memoryBudgetSettledTo: Math.round(raw.memoryBudgetSettledTo) }
        : {}),
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function writeSettings(file: string, settings: MaintenanceSettings): MaintenanceSettings {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  try {
    writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
  return settings
}

/** Never throws: an absent, unreadable or malformed settings file reads as the defaults. */
export function readMaintenance(root: string, name: string): MaintenanceSettings {
  return readSettings(maintenancePath(root, name))
}

/** Writes the settings file. A budget outside the range is refused, never quietly clamped. */
export function writeMaintenance(
  root: string,
  name: string,
  input: { memoryBudgetTokens?: unknown; memoryBudgetSettled?: unknown; memoryBudgetSettledTo?: unknown },
  now = new Date(),
): MaintenanceSettings {
  if (input.memoryBudgetTokens !== undefined && (typeof input.memoryBudgetTokens !== "number" || !Number.isFinite(input.memoryBudgetTokens))) {
    throw new Error("memoryBudgetTokens must be a number")
  }
  if (input.memoryBudgetSettled !== undefined && typeof input.memoryBudgetSettled !== "boolean") {
    throw new Error("memoryBudgetSettled must be a boolean")
  }
  const current = readMaintenance(root, name)
  const settledTo: unknown =
    input.memoryBudgetSettledTo !== undefined
      ? input.memoryBudgetSettledTo
      : current.memoryBudgetSettledTo
  const settings: MaintenanceSettings = {
    schemaVersion: 1,
    memoryBudgetTokens:
      input.memoryBudgetTokens !== undefined ? assertBudgetInRange(input.memoryBudgetTokens as number) : current.memoryBudgetTokens,
    memoryBudgetSettled:
      input.memoryBudgetSettled !== undefined ? (input.memoryBudgetSettled as boolean) : current.memoryBudgetSettled,
    ...(typeof settledTo === "number" && Number.isFinite(settledTo) ? { memoryBudgetSettledTo: Math.round(settledTo) } : {}),
    updatedAt: now.toISOString(),
  }
  return writeSettings(maintenancePath(root, name), settings)
}

/**
 * The first read of an expert's budget raises it to the expert's own size plus a
 * quarter (at least the default, at most the ceiling), so its first Memorize
 * does not archive most notes. An expert whose budget was set explicitly keeps
 * what it has, and either way the question is asked exactly once. A settings
 * file that cannot be written leaves the question for the next reader.
 */
export function settleBudget(root: string, name: string, options: { memoryBudgetTokens: number }): BudgetSettlement {
  const settings = readMaintenance(root, name)
  const hasFile = existsSync(maintenancePath(root, name))
  const current = hasFile ? settings.memoryBudgetTokens : options.memoryBudgetTokens
  if (settings.memoryBudgetSettled) return { settled: false, from: current, to: current }

  // An explicitly set budget is kept: only the default is raised to fit the
  // expert's own memory file, and the question is asked exactly once.
  if (current !== MEMORY_BUDGET_DEFAULT_TOKENS) {
    writeMaintenance(root, name, { memoryBudgetTokens: current, memoryBudgetSettled: true })
    return { settled: false, from: current, to: current }
  }

  let memory: string
  try {
    memory = readFileSync(expertPaths(root, name).memory, "utf8")
  } catch {
    return { settled: false, from: current, to: current }
  }
  const size = memoryStats(memory).tokens
  const to = Math.min(
    MEMORY_BUDGET_MAX_TOKENS,
    Math.max(MEMORY_BUDGET_MIN_TOKENS, Math.max(MEMORY_BUDGET_DEFAULT_TOKENS, Math.ceil((size * 1.25) / 1000) * 1000)),
  )
  if (to !== current) {
    writeMaintenance(root, name, { memoryBudgetTokens: to, memoryBudgetSettled: true, memoryBudgetSettledTo: to })
    return { settled: true, from: current, to }
  }
  // The question was asked and the default already fits: it did not move.
  writeMaintenance(root, name, { memoryBudgetSettled: true })
  return { settled: false, from: current, to: current }
}

/**
 * The budget a lifecycle flow works against: the settings file once it exists,
 * the configured option while it does not. Reading it settles the question.
 */
export function effectiveBudgetTokens(root: string, name: string, options: { memoryBudgetTokens: number }): number {
  settleBudget(root, name, options)
  return existsSync(maintenancePath(root, name)) ? readMaintenance(root, name).memoryBudgetTokens : options.memoryBudgetTokens
}