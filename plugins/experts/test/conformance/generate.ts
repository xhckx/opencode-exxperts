// Ground-truth generator: runs the pinned upstream pure modules and writes the
// expected rankings to fixtures/*.json. Run once, commit the output.
//
// Usage: UPSTREAM=/path/to/exxperts-orig tsx test/conformance/generate.ts

import { writeFile, mkdir } from "node:fs/promises"
import { join } from "node:path"

const UPSTREAM = process.env.UPSTREAM ?? "/private/var/folders/xj/3q201hwj2h1cr5r9rhlcvzn40000gn/T/opencode/exxperts-orig"
const FIXTURES = join(import.meta.dirname, "fixtures")

interface GroundTruthDoc {
  id: string
  source: "note" | "archive" | "conversation"
  topic?: string
  date: string
  text: string
}

interface GroundTruthCase {
  id: string
  docs: GroundTruthDoc[]
  query: string
  scopes?: readonly string[]
  limit?: number
}

interface GroundTruthFixture {
  area: "recall"
  version: 1
  cases: Array<GroundTruthCase & { expected: { order: string[]; total: number } }>
}

// Import the upstream search module dynamically.
const upstreamPath = join(UPSTREAM, "apps/web-server/src/memory-search-index.ts")

async function loadUpstream() {
  const { buildIndex, search } = await import(upstreamPath)
  return { buildIndex, search }
}

async function generate() {
  const { buildIndex, search } = await loadUpstream()

  // Test case 1: basic recall with topic matching.
  const case1: GroundTruthCase = {
    id: "topic-match",
    docs: [
      { id: "m-0001", source: "note", topic: "Überweisung", date: "2025-03-12", text: "Staffelrabatt ab 55.000 Euro Umsatz." },
      { id: "m-0002", source: "note", topic: "Mahnwesen", date: "2025-04-01", text: "Mahnungen laufen über SAP." },
    ],
    query: "Ueberweisung",
  }

  // Test case 2: number folding.
  const case2: GroundTruthCase = {
    id: "number-fold",
    docs: [
      { id: "m-0003", source: "note", date: "2025-05-01", text: "Der Betrag war 55.000 Euro." },
      { id: "m-0004", source: "note", date: "2025-06-01", text: "Der Preis ist 1.5k." },
    ],
    query: "55000",
  }

  // Test case 3: date folding.
  const case3: GroundTruthCase = {
    id: "date-fold",
    docs: [
      { id: "m-0005", source: "note", date: "2025-03-12", text: "Stand: 12. März 2025" },
      { id: "m-0006", source: "note", date: "2025-04-01", text: "Rechnung vom 01.04.2025" },
    ],
    query: "2025-03-12",
  }

  // Test case 4: language guessing (German vs English).
  const case4: GroundTruthCase = {
    id: "language-guess",
    docs: [
      { id: "m-0007", source: "note", topic: "Rechnung", date: "2025-07-01", text: "Die Rechnung ist fällig." },
      { id: "m-0008", source: "note", topic: "Invoice", date: "2025-08-01", text: "The invoice is due." },
    ],
    query: "invoice",
  }

  // Test case 5: prefix expansion.
  const case5: GroundTruthCase = {
    id: "prefix-expand",
    docs: [
      { id: "m-0009", source: "note", date: "2025-09-01", text: "Das Notebook ist neu." },
      { id: "m-0010", source: "note", date: "2025-10-01", text: "Die Notiz ist wichtig." },
    ],
    query: "note",
  }

  const cases: GroundTruthCase[] = [case1, case2, case3, case4, case5]

  const fixture: GroundTruthFixture = {
    area: "recall",
    version: 1,
    cases: [],
  }

  for (const testCase of cases) {
    const docs = testCase.docs.map((doc) => ({
      id: doc.id,
      source: doc.source,
      ...(doc.topic ? { topic: doc.topic } : {}),
      date: doc.date,
      text: doc.text,
    }))

    const index = buildIndex(docs)
    const hits = search(index, testCase.query, { limit: testCase.limit ?? 10 })

    fixture.cases.push({
      ...testCase,
      expected: {
        order: hits.map((hit) => hit.doc.id),
        total: hits.length,
      },
    })
  }

  await mkdir(FIXTURES, { recursive: true })
  await writeFile(join(FIXTURES, "recall.json"), JSON.stringify(fixture, null, 2))
  console.log(`Generated ${fixture.cases.length} test cases → fixtures/recall.json`)
}

generate().catch((error) => {
  console.error("Generator failed:", error)
  process.exit(1)
})