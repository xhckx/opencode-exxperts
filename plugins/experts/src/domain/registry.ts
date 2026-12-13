import { chmod, mkdir, readFile, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { writeFileAtomic, writeFileOnce, withLock } from "../storage/atomic.js"
import { readExpertDocument, serializeExpertDocument, type ExpertDocument } from "../storage/expert.js"
import {
  emptyArchive,
  emptyMemory,
  memoryStats,
  readMemory,
  splitMemory,
  type MemoryStats,
} from "../storage/memory.js"
import {
  assertName,
  expertExists,
  expertPaths,
  isName,
  listNameDirs,
  deriveName,
  ExpertError,
} from "../storage/paths.js"

export interface CreateExpertInput {
  title: string
  name?: string
  description?: string
  instructions?: string
  model?: string | null
}

export interface UpdateExpertInput {
  title?: string
  description?: string
  instructions?: string
  /** `undefined` leaves the model unchanged, `null` clears it. */
  model?: string | null
}

export interface ExpertSummary {
  name: string
  title: string
  description: string
  model: string | null
  updated: string
  memory: MemoryStats
}

export interface ExpertDetail extends ExpertSummary {
  instructions: string
  memoryText: string
  chronos: string[]
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function eventsHeader(name: string): string {
  return `# Events: ${name}\n`
}

async function ensureRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700).catch(() => {})
}

async function summarize(root: string, name: string): Promise<ExpertSummary | null> {
  const paths = expertPaths(root, name)
  try {
    const doc = await readExpertDocument(paths.expert, name)
    const memoryText = await readMemory(paths.memory, doc.meta.title)
    return {
      name,
      title: doc.meta.title,
      description: doc.meta.description,
      model: doc.meta.model,
      updated: doc.meta.updated,
      memory: memoryStats(memoryText),
    }
  } catch {
    return null
  }
}

export async function listExperts(root: string): Promise<ExpertSummary[]> {
  const names = listNameDirs(root)
  const summaries = await Promise.all(names.map((name) => summarize(root, name)))
  return summaries.filter((entry): entry is ExpertSummary => entry !== null).sort((a, b) => a.title.localeCompare(b.title))
}

export async function getExpert(root: string, nameInput: string): Promise<ExpertDetail> {
  const name = assertName(nameInput)
  const paths = expertPaths(root, name)
  if (!expertExists(root, name)) {
    throw new ExpertError("not-found", `Kein Experte "${name}". Nutze /expert list.`)
  }
  const doc = await readExpertDocument(paths.expert, name)
  const memoryText = await readMemory(paths.memory, doc.meta.title)
  const chronos = splitMemory(memoryText)
    .sections.get("Chronos")!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
  return {
    name,
    title: doc.meta.title,
    description: doc.meta.description,
    model: doc.meta.model,
    updated: doc.meta.updated,
    instructions: doc.instructions,
    memory: memoryStats(memoryText),
    memoryText,
    chronos,
  }
}

export async function createExpert(root: string, input: CreateExpertInput): Promise<ExpertSummary> {
  await ensureRoot(root)
  const title = input.title.trim()
  if (!title) throw new ExpertError("invalid-name", "Titel fehlt. Nutze /expert new <name> [Titel].")
  const name = input.name ? assertName(input.name.trim().toLowerCase()) : deriveName(title)
  const paths = expertPaths(root, name)

  return withLock(paths.lock, async () => {
    if (await writeFileOnce(paths.expert, "")) {
      // We won the race for EXPERT.md; the rest of the directory is ours.
    } else {
      throw new ExpertError("exists", `Experte "${name}" existiert bereits.`)
    }
    const now = today()
    const doc: ExpertDocument = {
      meta: {
        title,
        name,
        description: (input.description ?? "").trim(),
        model: input.model?.trim() || null,
        created: now,
        updated: now,
      },
      instructions: (input.instructions ?? "").trim(),
    }
    await writeFileAtomic(paths.expert, serializeExpertDocument(doc))
    await writeFileAtomic(paths.memory, emptyMemory(title))
    await writeFileAtomic(paths.archive, emptyArchive(title))
    await writeFileAtomic(paths.events, eventsHeader(name))
    await mkdir(paths.pending, { recursive: true, mode: 0o700 })
    await chmod(paths.dir, 0o700).catch(() => {})

    const memoryText = await readMemory(paths.memory, title)
    return {
      name,
      title,
      description: doc.meta.description,
      model: doc.meta.model,
      updated: now,
      memory: memoryStats(memoryText),
    }
  })
}

export async function updateExpert(root: string, nameInput: string, patch: UpdateExpertInput): Promise<ExpertDocument> {
  const name = assertName(nameInput)
  if (!expertExists(root, name)) {
    throw new ExpertError("not-found", `Kein Experte "${name}". Nutze /expert list.`)
  }
  const paths = expertPaths(root, name)
  return withLock(paths.lock, async () => {
    const doc = await readExpertDocument(paths.expert, name)
    const next: ExpertDocument = {
      meta: {
        ...doc.meta,
        title: patch.title?.trim() || doc.meta.title,
        description: patch.description !== undefined ? patch.description.trim() : doc.meta.description,
        model: patch.model !== undefined ? (patch.model?.trim() || null) : doc.meta.model,
        updated: today(),
      },
      instructions: patch.instructions !== undefined ? patch.instructions : doc.instructions,
    }
    await writeFileAtomic(paths.expert, serializeExpertDocument(next))
    return next
  })
}

/** Moves the expert to `<root>/.trash/<name>-<timestamp>/`; nothing is deleted. */
export async function removeExpert(root: string, nameInput: string): Promise<string> {
  const name = assertName(nameInput)
  if (!expertExists(root, name)) {
    throw new ExpertError("not-found", `Kein Experte "${name}". Nutze /expert list.`)
  }
  const paths = expertPaths(root, name)
  return withLock(paths.lock, async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const target = join(root, ".trash", `${name}-${stamp}`)
    await mkdir(join(root, ".trash"), { recursive: true, mode: 0o700 })
    await rename(paths.dir, target)
    return target
  })
}

export async function expertModel(root: string, nameInput: string): Promise<string | null> {
  if (!isName(nameInput)) return null
  try {
    const doc = await readExpertDocument(expertPaths(root, nameInput).expert, nameInput)
    return doc.meta.model
  } catch {
    return null
  }
}

export async function readExpertRaw(root: string, nameInput: string): Promise<string> {
  const name = assertName(nameInput)
  try {
    return await readFile(expertPaths(root, name).expert, "utf8")
  } catch {
    throw new ExpertError("not-found", `Kein Experte "${name}". Nutze /expert list.`)
  }
}

export async function emptyTrash(root: string): Promise<void> {
  await rm(join(root, ".trash"), { recursive: true, force: true })
}
