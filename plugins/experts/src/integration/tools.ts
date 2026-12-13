import type { JsonSchema } from "effect"
import type { Plugin } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"
import { consultExpert } from "../domain/consult.js"
import { redactedGenerate } from "../generate.js"
import { ALL_SCOPES, countableRows, recallExpert, type RecallResult, type RecallScope } from "../domain/recall.js"
import { listExperts, type ExpertSummary } from "../domain/registry.js"
import { recordUse } from "../storage/use.js"
import { effectiveBudgetTokens } from "../storage/maintenance.js"

type Context = Plugin.Context

const LIST_INPUT: JsonSchema.JsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
}

const CONSULT_INPUT: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Name des Experten, z. B. billing. Nutze expert_list für verfügbare Namen.",
    },
    question: {
      type: "string",
      description: "Die Frage an den Experten. Je konkreter, desto besser.",
    },
  },
  required: ["name", "question"],
  additionalProperties: false,
}

const RECALL_INPUT: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Name des Experten.",
    },
    query: {
      type: "string",
      description: "Suchbegriffe oder Frage. Umlaute, Daten und Zahlen werden normalisiert.",
    },
    scopes: {
      type: "array",
      description: "Optional: notes, open, waiting, chronos, archive. Default: alle.",
      items: { type: "string", enum: [...ALL_SCOPES] },
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 25,
      description: "Maximale Trefferzahl (Default 10, maximal 25).",
    },
  },
  required: ["name", "query"],
  additionalProperties: false,
}

const SOURCE_LABEL: Record<string, string> = {
  note: "Note",
  archive: "Archiv",
  conversation: "Gespräch",
  chronos: "Chronos",
}

function modelLabel(expert: ExpertSummary, options: ExpertOptions): string {
  if (expert.model) return expert.model
  if (options.defaultModel) return options.defaultModel
  return "Session-Modell"
}

function formatList(experts: ExpertSummary[], options: ExpertOptions): string {
  if (experts.length === 0) {
    return "Keine Experten vorhanden. Anlegen mit /expert new <name> [title]."
  }
  const width = Math.max(...experts.map((expert) => expert.name.length))
  const lines = experts.map((expert) => {
    const description = expert.description ? ` — ${expert.description}` : ""
    return [
      `${expert.name.padEnd(width)}  ${expert.title}${description}`,
      `${" ".repeat(width + 4)}${expert.memory.notes} Notes · ${expert.memory.openItems} Open · ${expert.memory.waiting} Waiting · ~${expert.memory.tokens}/${effectiveBudgetTokens(options.root, expert.name, options)} Tokens · Modell: ${modelLabel(expert, options)}`,
    ].join("\n")
  })
  return [`${experts.length} Experte(n):`, ...lines].join("\n")
}

function formatRecall(result: RecallResult): string {
  if (result.rows.length === 0) {
    return `Keine Treffer für "${result.query}" bei ${result.name}.`
  }
  const lines = result.rows.map((row) => {
    const date = row.date ?? "ohne Datum"
    const id = row.id ? ` [${row.id}]` : ""
    return `  ${date} · ${SOURCE_LABEL[row.source] ?? row.source}${id} · ${row.text}`
  })
  return [
    `${result.rows.length} von ${result.total} Treffer(n) für "${result.query}" bei ${result.name}:`,
    ...lines,
  ].join("\n")
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isScope(value: string): value is RecallScope {
  return (ALL_SCOPES as readonly string[]).includes(value)
}

interface ConsultArguments {
  name: string
  question: string
}

interface RecallArguments {
  name: string
  query: string
  scopes?: unknown
  limit?: unknown
}

type SessionID = Parameters<Context["session"]["get"]>[0]["sessionID"]

async function sessionModel(ctx: Context, sessionID: SessionID) {
  try {
    const session = await ctx.session.get({ sessionID })
    return session.model
  } catch {
    return undefined
  }
}

export async function registerTools(ctx: Context, options: ExpertOptions): Promise<void> {
  await ctx.tool.transform((editor) => {
    const namespace = { namespace: "expert" }

    editor.add({
      name: "list",
      description:
        "Listet alle persistenten Experten mit Name, Titel, Beschreibung, Memory-Füllstand und Modell. Rufe dieses Tool zuerst auf, wenn du einen Expertennamen nicht kennst.",
      input: LIST_INPUT,
      options: namespace,
      execute: async () => {
        try {
          const experts = await listExperts(options.root)
          return {
            content: formatList(experts, options),
            metadata: {
              experts: experts.map((expert) => ({
                name: expert.name,
                title: expert.title,
                description: expert.description,
                model: modelLabel(expert, options),
                memory: expert.memory,
              })),
            },
          }
        } catch (error) {
          throw new Error(`Experten konnten nicht gelistet werden: ${errorMessage(error)}`)
        }
      },
    })

    editor.add({
      name: "consult",
      description:
        "Konsultiere einen persistenten Experten read-only. Der Experte antwortet aus seiner Definition und seinem Memory; die Session wird nicht verändert. Nutze expert_list für verfügbare Namen.",
      input: CONSULT_INPUT,
      options: namespace,
      execute: async (raw, context) => {
        const input = raw as ConsultArguments
        const name = typeof input.name === "string" ? input.name.trim() : ""
        const question = typeof input.question === "string" ? input.question.trim() : ""
        if (!name) throw new Error("name fehlt. Nutze expert_list für verfügbare Experten.")
        if (!question) throw new Error("question fehlt.")

        try {
          const model = await sessionModel(ctx, context.sessionID)
          const guard = redactedGenerate(
            (request) => ctx.experimental.generate.text(request),
            options.redactSecrets,
          )
          const result = await consultExpert({
            root: options.root,
            options,
            name,
            question,
            sessionModel: model,
            generate: guard.generate,
            signal: context.signal,
          })
          const header = [
            `Experte: ${result.title} (${result.name})`,
            `Modell: ${result.model ?? "Host-Default"}`,
            `Fundstellen: ${result.hits.length}`,
            result.memoryTruncated ? "Memory: gekürzt" : null,
          ]
            .filter((line): line is string => line !== null)
            .join(" · ")
          return {
            content: `${header}\n\n${result.text || "(leere Antwort)"}`,
            metadata: {
              name: result.name,
              model: result.model,
              hits: result.hits.length,
              memoryTruncated: result.memoryTruncated,
              memoryTokens: result.memoryTokens,
              redactions: guard.redactions().count,
            },
          }
        } catch (error) {
          throw new Error(`Konsultation fehlgeschlagen: ${errorMessage(error)}`)
        }
      },
    })

    editor.add({
      name: "recall",
      description:
        "Durchsuche das Memory und Archiv eines Experten read-only nach Stichwörtern. Liefert Treffer mit Datum und Quelle (Note, Gespräch, Chronos, Archiv).",
      input: RECALL_INPUT,
      options: namespace,
      execute: async (raw) => {
        const input = raw as RecallArguments
        const name = typeof input.name === "string" ? input.name.trim() : ""
        const query = typeof input.query === "string" ? input.query.trim() : ""
        if (!name) throw new Error("name fehlt. Nutze expert_list für verfügbare Experten.")
        if (!query) throw new Error("query fehlt.")

        const scopes = Array.isArray(input.scopes)
          ? input.scopes.filter((value): value is RecallScope => typeof value === "string" && isScope(value))
          : undefined
        const limit =
          typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.round(input.limit) : undefined

        try {
          const result = await recallExpert(options.root, name, query, {
            ...(scopes && scopes.length > 0 ? { scopes } : {}),
            ...(limit !== undefined ? { limit } : {}),
          })
          recordUse(options.root, name, countableRows(result.rows))
          return {
            content: formatRecall(result),
            metadata: {
              name: result.name,
              query: result.query,
              total: result.total,
              rows: result.rows,
            },
          }
        } catch (error) {
          throw new Error(`Recall fehlgeschlagen: ${errorMessage(error)}`)
        }
      },
    })
  })
}