import { mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { randomBytes } from "node:crypto"
import { ExpertError } from "./paths.js"

/** Write a file so readers see either the old or the new content, never a partial file. */
export async function writeFileAtomic(path: string, content: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${randomBytes(6).toString("hex")}`
  try {
    await writeFile(tmp, content, { encoding: "utf8", mode })
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

/** Write only if the file does not exist yet. Returns false when it already exists. */
export async function writeFileOnce(path: string, content: string, mode = 0o600): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true })
  try {
    const handle = await open(path, "wx", mode)
    try {
      await handle.writeFile(content, "utf8")
    } finally {
      await handle.close()
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
    throw error
  }
}

const LOCK_STALE_MS = 30_000
const LOCK_TIMEOUT_MS = 5_000
const LOCK_RETRY_MS = 50

/**
 * Directory-based lock: `mkdir` is atomic, so exactly one holder wins.
 * Stale locks (crashed holder) are broken by mtime.
 */
export async function withLock<T>(lockPath: string, action: () => Promise<T>): Promise<T> {
  await mkdir(dirname(lockPath), { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      await mkdir(lockPath)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      let age = 0
      try {
        age = Date.now() - (await stat(lockPath)).mtimeMs
      } catch {
        continue
      }
      if (age > LOCK_STALE_MS) {
        await rm(lockPath, { recursive: true, force: true })
        continue
      }
      if (Date.now() > deadline) {
        throw new ExpertError("busy", "Experten-Verzeichnis ist gerade gesperrt. Bitte gleich erneut versuchen.")
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS))
    }
  }
  try {
    return await action()
  } finally {
    await rm(lockPath, { recursive: true, force: true })
  }
}

export function lockPath(paths: { dir: string }): string {
  return join(paths.dir, ".lock")
}
