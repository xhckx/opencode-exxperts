import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { emptyUse, readUse, recordUse, flushUse, USE_MAX_IDS, USE_FILE } from "../src/storage/use.js"

const root = await mkdtemp(join(tmpdir(), "experts-use-"))

try {
  // empty + absent reads as no use
  assert.deepEqual(emptyUse(), { notes: {}, archive: {} })
  assert.deepEqual(readUse(root, "ghost"), { notes: {}, archive: {} })

  // record + flush writes the sidecar
  recordUse(root, "billing", [{ id: "m-1", source: "note" }], { now: new Date("2025-03-12T10:00:00.000Z") })
  flushUse("billing")
  let file = JSON.parse(await readFile(join(root, "billing", ".use", USE_FILE), "utf8"))
  assert.equal(file.schemaVersion, 1)
  assert.deepEqual(file.notes["m-1"], { hits: 1, last: "2025-03-12" })
  assert.deepEqual(file.archive, {})

  // merge on write: hits add up, later day wins
  recordUse(root, "billing", [{ id: "m-1", source: "note" }], { now: new Date("2025-03-12T11:00:00.000Z") })
  recordUse(root, "billing", [{ id: "m-1", source: "note" }], { now: new Date("2025-03-20T11:00:00.000Z") })
  flushUse("billing")
  file = JSON.parse(await readFile(join(root, "billing", ".use", USE_FILE), "utf8"))
  assert.deepEqual(file.notes["m-1"], { hits: 3, last: "2025-03-20" })

  // a non-note/archive source is not counted
  recordUse(root, "billing", [{ id: "x-1", source: "conversation" as "note" }], { now: new Date("2025-03-21") })
  flushUse("billing")
  file = JSON.parse(await readFile(join(root, "billing", ".use", USE_FILE), "utf8"))
  assert.equal(file.notes["x-1"], undefined)

  // an id that fails the id rule is dropped, never throws
  recordUse(root, "billing", [{ id: "bad/id", source: "note" }], { now: new Date("2025-03-21") })
  flushUse("billing")
  file = JSON.parse(await readFile(join(root, "billing", ".use", USE_FILE), "utf8"))
  assert.equal(file.notes["bad/id"], undefined)

  // trim to cap: least recently used (oldest day, then fewest hits) goes first
  const manyRoot = await mkdtemp(join(tmpdir(), "experts-use-trim-"))
  try {
    const rows = []
    for (let i = 0; i < USE_MAX_IDS + 10; i += 1) {
      rows.push({ id: `m-${String(i).padStart(5, "0")}`, source: "note" })
    }
    // two passes: first pass fills the buffer, second records again so merge runs
    recordUse(manyRoot, "fat", rows, { now: new Date("2025-01-01") })
    recordUse(manyRoot, "fat", rows, { now: new Date("2025-01-02") })
    flushUse("fat")
    const fat = JSON.parse(await readFile(join(manyRoot, "fat", ".use", USE_FILE), "utf8"))
    const ids = Object.keys(fat.notes)
    assert.equal(ids.length, USE_MAX_IDS)
    // the oldest-day, fewest-hit ids were dropped: m-00000..m-00009 had two hits
    // each on 2025-01-02 but the very first recorded are the lowest ids; verify
    // the cap is held and the retained ids are the highest-numbered (most recent
    // insertion order is irrelevant; ranking is by day then hits).
    assert.ok(ids.includes(`m-${String(USE_MAX_IDS + 9).padStart(5, "0")}`))
    assert.ok(!ids.includes("m-00000"))
  } finally {
    await rm(manyRoot, { recursive: true, force: true })
  }

  console.log("use smoke ok")
} finally {
  await rm(root, { recursive: true, force: true })
}