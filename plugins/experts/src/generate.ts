import type { GenerateText } from "./domain/consult.js"
import { redactSecrets, type RedactionResult } from "./redaction.js"

export interface RedactedGenerate {
  generate: GenerateText
  /** Redaction result of the most recent call. Counts and kinds only, never content. */
  redactions: () => RedactionResult
}

/**
 * SPEC §10: redaction applies before every generate call. Wrapping the host
 * `generate.text` here makes the guard structural: no call site can bypass it,
 * and redaction is idempotent (already-redacted markers never re-match).
 */
export function redactedGenerate(host: GenerateText, enabled: boolean): RedactedGenerate {
  let last: RedactionResult = { text: "", count: 0, kinds: [] }

  return {
    generate: async (input) => {
      last = redactSecrets(input.prompt, enabled)
      const result = await host({ ...input, prompt: last.text })
      return { text: result.text }
    },
    redactions: () => last,
  }
}

/** One-line, content-free summary of a redaction result for command output. */
export function redactionNote(result: RedactionResult): string {
  return result.count === 0
    ? ""
    : [`Secrets redigiert: ${result.count}`, result.kinds.map((kind) => kind).join(", ")].join(" · ")
}