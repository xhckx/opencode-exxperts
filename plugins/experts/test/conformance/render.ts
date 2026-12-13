import { splitMemory, type SectionName } from "../../src/storage/memory.js"

export type FixtureScope = "notes" | "open" | "waiting" | "chronos" | "archive"

export interface FixtureDoc {
  id: string
  /** Local section the doc lives in; drives the source label the recall row reports. */
  scope: FixtureScope
  topic?: string
  kind?: "practice" | "fact" | "event" | "closed"
  date?: string
  text: string
  reason?: string
}

export interface FixtureCase {
  id: string
  docs: FixtureDoc[]
  query: string
  scopes?: readonly FixtureScope[]
  limit?: number
  expected: {
    order: string[]
    total: number
  }
}

export interface FixtureFile {
  area: "recall"
  version: number
  cases: FixtureCase[]
}

const SECTION_OF_SCOPE: Record<FixtureScope, SectionName | null> = {
  notes: "Notes",
  open: "Open items",
  waiting: "Waiting conversations",
  chronos: "Chronos",
  archive: null,
}

/** Renders a doc set into local on-disk memory + archive text, faithful to the on-disk format. */
export function renderMemory(docs: readonly FixtureDoc[]): { memory: string; archive: string } {
  const sections: Record<SectionName, string[]> = {
    Chronos: [],
    Notes: [],
    "Open items": [],
    "Waiting conversations": [],
  }
  const archiveBlocks: string[] = []

  for (const doc of docs) {
    const section = SECTION_OF_SCOPE[doc.scope]
    if (section === null) {
      const date = doc.date ?? "2026-01-01"
      const reason = doc.reason ?? "veraltet"
      archiveBlocks.push(`## ${date} — ${reason}\n\n${doc.text}`)
      continue
    }

    if (doc.scope === "chronos") {
      sections.Chronos.push(doc.date ? `- ${doc.date} — ${doc.text}` : `- ${doc.text}`)
      continue
    }

    if (doc.scope === "waiting") {
      sections["Waiting conversations"].push(doc.topic ? [`### ${doc.topic}`, doc.text].join("\n") : doc.text)
      continue
    }

    const attrs = [`id=${doc.id}`]
    if (doc.kind) attrs.push(`kind=${doc.kind}`)
    if (doc.date) attrs.push(`saved=${doc.date}`)
    const marker = `<!-- e: ${attrs.join(" ")} -->`
    const block = doc.topic ? [`### ${doc.topic}`, marker, doc.text].join("\n") : [marker, doc.text].join("\n")
    sections[section].push(block)
  }

  const sectionText = (name: SectionName): string => sections[name].filter(Boolean).join("\n\n")
  const body = [
    `# Memory: Conformance`,
    "",
    `## Chronos\n${sectionText("Chronos")}`,
    "",
    `## Notes\n${sectionText("Notes")}`,
    "",
    `## Open items\n${sectionText("Open items")}`,
    "",
    `## Waiting conversations\n${sectionText("Waiting conversations")}`,
  ].join("\n")

  const archive = archiveBlocks.length > 0
    ? [`# Archive: Conformance`, "", ...archiveBlocks].join("\n\n")
    : "# Archive: Conformance\n"

  return { memory: body, archive }
}

/** Splits a rendered memory into the section scopes a fixture declares, for the runner to feed recall. */
export function scopesOf(docs: readonly FixtureDoc[]): FixtureScope[] {
  return [...new Set(docs.map((doc) => doc.scope))]
}