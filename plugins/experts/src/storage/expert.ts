import { readFile } from "node:fs/promises"

export interface ExpertMeta {
  title: string
  name: string
  description: string
  model: string | null
  created: string
  updated: string
}

export interface ExpertDocument {
  meta: ExpertMeta
  instructions: string
}

const SAFE = /^[A-Za-z0-9À-ÿ .,;:!?()/&%+_#@'’\-–—]+$/

function encodeScalar(value: string | null): string {
  if (value === null) return "null"
  const oneLine = value.replace(/\r?\n/g, " ").trim()
  if (oneLine === "") return '""'
  if (SAFE.test(oneLine) && !oneLine.startsWith(" ") && !oneLine.endsWith(" ")) return oneLine
  return JSON.stringify(oneLine)
}

function decodeScalar(raw: string): string | null {
  const value = raw.trim()
  if (value === "" || value === "null" || value === "~") return null
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value)
      return typeof parsed === "string" ? parsed : String(parsed)
    } catch {
      return value.replace(/^"|"$/g, "")
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
  return value
}

export function parseExpertDocument(text: string, fallbackName: string): ExpertDocument {
  const normalized = text.replace(/\r\n/g, "\n")
  const front = normalized.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!front) {
    return {
      meta: {
        title: fallbackName,
        name: fallbackName,
        description: "",
        model: null,
        created: "",
        updated: "",
      },
      instructions: normalized.trim(),
    }
  }
  const fields = new Map<string, string>()
  for (const line of front[1]!.split("\n")) {
    const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/)
    if (match) fields.set(match[1]!, match[2] ?? "")
  }
  const body = normalized.slice(front[0].length)
  const created = decodeScalar(fields.get("created") ?? "") ?? ""
  return {
    meta: {
      title: decodeScalar(fields.get("title") ?? "") ?? fallbackName,
      name: decodeScalar(fields.get("name") ?? "") ?? fallbackName,
      description: decodeScalar(fields.get("description") ?? "") ?? "",
      model: decodeScalar(fields.get("model") ?? ""),
      created,
      updated: decodeScalar(fields.get("updated") ?? "") ?? created,
    },
    instructions: body.replace(/^\n+/, "").replace(/\s+$/, ""),
  }
}

export function serializeExpertDocument(doc: ExpertDocument): string {
  const { meta } = doc
  const lines = [
    "---",
    `title: ${encodeScalar(meta.title)}`,
    `name: ${encodeScalar(meta.name)}`,
    `description: ${encodeScalar(meta.description)}`,
    `model: ${encodeScalar(meta.model)}`,
    `created: ${encodeScalar(meta.created)}`,
    `updated: ${encodeScalar(meta.updated)}`,
    "---",
    "",
    doc.instructions.replace(/\s+$/g, ""),
    "",
  ]
  return lines.join("\n")
}

export async function readExpertDocument(path: string, fallbackName: string): Promise<ExpertDocument> {
  return parseExpertDocument(await readFile(path, "utf8"), fallbackName)
}
