// Conformance runner: loads fixtures, renders each doc set into the local
// on-disk format, runs the local recall, and asserts the ranking matches the
// ground truth captured from the pinned upstream module.
//
// Usage: tsx test/conformance/run.ts

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import assert from "node:assert/strict"
import { recallText } from "../../src/domain/recall.js"
import { renderMemory, type FixtureDoc, type FixtureScope } from "./render.js"

interface FixtureCase {
  id: string
  docs: Array<{
    id: string
    source: "note" | "archive" | "conversation"
    topic?: string
    date: string
    text: string
  }>
  query: string
  scopes?: readonly string[]
  limit?: number
  expected: {
    order: string[]
    total: number
  }
}

interface FixtureFile {
  area: "recall"
  version: number
  cases: FixtureCase[]
}

// Upstream `source` → local `scope`. "note" maps to the Notes section (the Open
// items section also reports source "note", but the scoring is identical, so the
// distinction does not affect the ranking).
const SCOPE_OF_SOURCE: Record<FixtureCase["docs"][number]["source"], FixtureScope> = {
  note: "notes",
  conversation: "waiting",
  archive: "archive",
}

function toFixtureDocs(docs: FixtureCase["docs"]): FixtureDoc[] {
  return docs.map((doc) => ({
    id: doc.id,
    scope: SCOPE_OF_SOURCE[doc.source],
    ...(doc.topic ? { topic: doc.topic } : {}),
    date: doc.date,
    text: doc.text,
  }))
}

async function main() {
  const fixturePath = join(import.meta.dirname, "fixtures", "recall.json")
  const fixture: FixtureFile = JSON.parse(await readFile(fixturePath, "utf8"))

  let passed = 0
  let failed = 0

  for (const testCase of fixture.cases) {
    const docs = toFixtureDocs(testCase.docs)
    const { memory, archive } = renderMemory(docs)

    const result = recallText({
      name: "conformance",
      query: testCase.query,
      memory,
      archive,
      ...(testCase.scopes ? { scopes: testCase.scopes as FixtureScope[] } : {}),
      ...(testCase.limit !== undefined ? { limit: testCase.limit } : {}),
    })

    const actualOrder = result.rows.map((row) => row.id ?? "")
    const actualTotal = result.total

    try {
      assert.deepEqual(actualOrder, testCase.expected.order)
      assert.equal(actualTotal, testCase.expected.total)
      passed += 1
      console.log(`✓ ${testCase.id}`)
    } catch (error) {
      failed += 1
      console.error(`✗ ${testCase.id}`)
      console.error(`  query: ${testCase.query}`)
      console.error(`  expected order: ${JSON.stringify(testCase.expected.order)}`)
      console.error(`  actual order:   ${JSON.stringify(actualOrder)}`)
      console.error(`  expected total: ${testCase.expected.total}`)
      console.error(`  actual total:   ${actualTotal}`)
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) {
    process.exit(1)
  }
}

main().catch((error) => {
  console.error("Runner failed:", error)
  process.exit(1)
})