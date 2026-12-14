import { Model } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"
import { buildConsultPrompt, CONSULT_MAX_STACK_EXCHANGES, CONSULT_QUESTION_MAX_CHARS, CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS, type ConsultPriorExchange } from "../prompts/consult.js"
import { getExpert, type ExpertDetail } from "./registry.js"
import { countableRows, recallExpert, type RecallRow } from "./recall.js"
import { recordUse } from "../storage/use.js"
import { effectiveBudgetTokens } from "../storage/maintenance.js"

/** Structural model reference; the promise API decodes refs to plain strings. */
export interface ModelLike {
  readonly id: string
  readonly providerID: string
  readonly variant?: string | undefined
}

export interface GenerateTextInput {
  prompt: string
  model?: Model.Ref
}

export type GenerateText = (input: GenerateTextInput) => Promise<{ readonly text: string }>

export interface ConsultInput {
  root: string
  options: ExpertOptions
  name: string
  question: string
  /**
   * Earlier exchanges in THIS consult, oldest-first (wire input is untrusted and
   * gets normalized). Absent → single consult, prompt unchanged.
   */
  priorExchanges?: unknown
  /** Session model used when neither the expert nor the options define one. */
  sessionModel?: ModelLike | undefined
  generate: GenerateText
  signal?: AbortSignal
  /** Top-N recall hits added to the prompt. Default 5. */
  recallLimit?: number
}

export interface ConsultResult {
  name: string
  title: string
  model: string | null
  text: string
  hits: RecallRow[]
  memoryTruncated: boolean
  memoryTokens: number
}

/** Parses `provider/model` (and optional `#variant`) into a model reference. */
export function parseModelRef(value: string | null | undefined): Model.Ref | undefined {
  const input = value?.trim()
  if (!input) return undefined
  try {
    return Model.Ref.parse(input)
  } catch {
    return undefined
  }
}

export function formatModelRef(model: ModelLike | undefined): string | null {
  if (!model) return null
  const variant = model.variant ? `#${model.variant}` : ""
  return `${model.providerID}/${model.id}${variant}`
}

function asModelRef(model: ModelLike): Model.Ref {
  return parseModelRef(formatModelRef(model) ?? "") ?? (model as Model.Ref)
}

/** Re-parses a plain (decoded) model ref into the branded form `generate.text` expects. */
export function toModelRef(model: ModelLike | undefined): Model.Ref | undefined {
  return model ? asModelRef(model) : undefined
}

/**
 * Strict validation for the stacked-consult `priorExchanges` wire field. The
 * domain stays stateless — the caller holds the history — so this is the trust
 * boundary: reject junk, enforce the 20-exchange backstop cap, and the
 * per-question length limit. A follow-up carries N-1 prior exchanges, so a 20th
 * prior would make a 21st exchange; that (and above) is refused. An over-boundary
 * answer is cut at the wire limit, not refused — long legitimate answers are
 * re-fed truncated, matching the prompt's own trim discipline. Returns [] for an
 * absent field (single consult).
 */
export function normalizeConsultPriorExchanges(raw: unknown): ConsultPriorExchange[] {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new Error("priorExchanges must be an array")
  if (raw.length >= CONSULT_MAX_STACK_EXCHANGES) {
    throw new Error(`priorExchanges exceeds the ${String(CONSULT_MAX_STACK_EXCHANGES)}-exchange stack cap`)
  }
  return (raw as Array<{ question?: unknown; answerMarkdown?: unknown }>).map((entry, index) => {
    const question = String(entry?.question ?? "").trim()
    const answerMarkdown = String(entry?.answerMarkdown ?? "").slice(0, CONSULT_PRIOR_ANSWER_BOUNDARY_MAX_CHARS)
    if (!question) throw new Error(`priorExchanges[${String(index)}].question is required`)
    if (question.length > CONSULT_QUESTION_MAX_CHARS) throw new Error(`priorExchanges[${String(index)}].question is too long`)
    if (!answerMarkdown.trim()) throw new Error(`priorExchanges[${String(index)}].answerMarkdown is required`)
    return { question, answerMarkdown }
  })
}

/**
 * Model priority: expert model → options default → session model → host default.
 * An explicitly configured but malformed expert model is an error, not a silent fallback.
 */
export function resolveConsultModel(
  expert: ExpertDetail,
  options: ExpertOptions,
  sessionModel?: ModelLike | undefined,
): { model: Model.Ref | undefined; label: string | null } {
  if (expert.model) {
    const model = parseModelRef(expert.model)
    if (!model) {
      throw new Error(
        `Modell "${expert.model}" bei Experte "${expert.name}" ist ungültig. Erwartet: provider/model (z. B. anthropic/claude-sonnet-5-5).`,
      )
    }
    return { model, label: formatModelRef(model) }
  }

  const fallback = parseModelRef(options.defaultModel)
  if (fallback) return { model: fallback, label: formatModelRef(fallback) }
  if (sessionModel) return { model: asModelRef(sessionModel), label: formatModelRef(sessionModel) }
  return { model: undefined, label: null }
}

/**
 * One isolated model call with the expert's definition and memory. Never writes
 * to the expert; the session only receives the tool result.
 */
export async function consultExpert(input: ConsultInput): Promise<ConsultResult> {
  if (!input.question.trim()) throw new Error("Die Frage ist leer.")

  const expert = await getExpert(input.root, input.name)
  const { model, label } = resolveConsultModel(expert, input.options, input.sessionModel)

  const recall = await recallExpert(input.root, expert.name, input.question, {
    scopes: ["notes", "open", "waiting", "chronos", "archive"],
    limit: input.recallLimit ?? 5,
  })

  // What the prompt showed counts as use; a recall never counts what it did not
  // put in front of the model.
  recordUse(input.root, expert.name, countableRows(recall.rows))

  // A stacked consult: earlier exchanges in THIS consult, re-fed into the
  // prompt. The domain boundary validates the wire shape + backstop cap; here
  // we only normalize into the buildConsultPrompt contract. Absent → single.
  const priorExchanges = normalizeConsultPriorExchanges(input.priorExchanges)

  const built = buildConsultPrompt({
    expert,
    question: input.question,
    hits: recall.rows,
    priorExchanges,
    budgetTokens: effectiveBudgetTokens(input.root, expert.name, input.options),
  })

  if (input.signal?.aborted) throw new Error("Konsultation abgebrochen.")

  const generated = await input.generate(
    model ? { model, prompt: built.prompt } : { prompt: built.prompt },
  )

  if (input.signal?.aborted) throw new Error("Konsultation abgebrochen.")

  return {
    name: expert.name,
    title: expert.title,
    model: label,
    text: generated.text.trim(),
    hits: recall.rows,
    memoryTruncated: built.memoryTruncated,
    memoryTokens: built.memoryTokens,
  }
}
