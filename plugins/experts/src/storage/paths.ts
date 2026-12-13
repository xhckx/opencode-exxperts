import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/

export class ExpertError extends Error {
  constructor(
    readonly code: "invalid-name" | "not-found" | "exists" | "busy" | "corrupt" | "stale" | "limit",
    message: string,
  ) {
    super(message)
    this.name = "ExpertError"
  }
}

export function isName(value: string): boolean {
  return NAME.test(value)
}

export function assertName(value: string): string {
  if (!isName(value)) {
    throw new ExpertError(
      "invalid-name",
      `Ungültiger Name "${value}". Erlaubt: a–z, 0–9 und "-", 2–41 Zeichen, Beginn alphanumerisch.`,
    )
  }
  return value
}

export function deriveName(title: string): string {
  const name = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ä/gi, "ae")
    .replace(/ö/gi, "oe")
    .replace(/ü/gi, "ue")
    .replace(/ß/gi, "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 41)
    .replace(/-+$/g, "")
  if (!isName(name)) {
    throw new ExpertError("invalid-name", `Aus "${title}" lässt sich kein gültiger Name ableiten. Bitte einen Namen angeben.`)
  }
  return name
}

export interface ExpertPaths {
  dir: string
  expert: string
  memory: string
  archive: string
  events: string
  pending: string
  lock: string
}

export function expertPaths(root: string, name: string): ExpertPaths {
  const dir = join(root, assertName(name))
  return {
    dir,
    expert: join(dir, "EXPERT.md"),
    memory: join(dir, "memory.md"),
    archive: join(dir, "archive.md"),
    events: join(dir, "events.md"),
    pending: join(dir, ".pending"),
    lock: join(dir, ".lock"),
  }
}

export function expertExists(root: string, name: string): boolean {
  return isName(name) && existsSync(join(root, name, "EXPERT.md"))
}

export function listNameDirs(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isName(entry.name) && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort()
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
