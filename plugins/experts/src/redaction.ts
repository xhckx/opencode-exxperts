export interface RedactionResult {
  text: string
  /** Number of replaced occurrences. */
  count: number
  /** Kinds that occurred, in order. */
  kinds: string[]
}

interface Rule {
  kind: string
  pattern: RegExp
  /**
   * Builds the replacement for one match. Receives the capture groups (1-based).
   * Assignment rules keep the key and delimiter verbatim (group 1) and redact only
   * the value, e.g. `password=geheim` → `password=[REDACTED:env-secret]`.
   */
  build: (groups: string[]) => string
}

const marker = (kind: string) => `[REDACTED:${kind}]`

/** Unquoted value of an assignment: any non-space, non-quote, non-brace run ≥ 4 chars. */
const VALUE = "[^\\s'\"\\[]{4,}"

const RULES: Rule[] = [
  {
    kind: "private-key",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    build: () => marker("private-key"),
  },
  {
    kind: "aws-key",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    build: () => marker("aws-key"),
  },
  {
    kind: "github-pat",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    build: () => marker("github-pat"),
  },
  {
    kind: "github-token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    build: () => marker("github-token"),
  },
  {
    kind: "openai-key",
    pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g,
    build: () => marker("openai-key"),
  },
  {
    kind: "slack-token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    build: () => marker("slack-token"),
  },
  {
    kind: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
    build: () => marker("jwt"),
  },
  {
    kind: "bearer",
    pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    build: () => marker("bearer"),
  },
  {
    // NAME=VALUE / NAME: VALUE where NAME looks like a credential (key/token/secret/password/…).
    // Values may be short (e.g. `password=geheim`); the key and delimiter stay verbatim.
    kind: "env-secret",
    pattern: new RegExp(
      String.raw`(\b[A-Za-z0-9_-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Za-z0-9_-]*\s*[:=]\s*)${VALUE}`,
      "gi",
    ),
    build: (g) => `${g[1] ?? ""}${marker("env-secret")}`,
  },
  {
    // quoted credential assignment: api_key="…" / token: '…'
    kind: "env-secret",
    pattern: new RegExp(
      String.raw`((?:api[_-]?key|auth[_-]?token|access[_-]?token|private[_-]?key|secret|password|passw?d|credential)["']?\s*[:=]\s*)(["'])(?!\s).+?\2`,
      "gi",
    ),
    build: (g) => `${g[1] ?? ""}${g[2] ?? ""}${marker("env-secret")}${g[2] ?? ""}`,
  },
  {
    // generic key: value where the key is a well-known credential name and the value
    // looks like an opaque secret (≥ 4 chars, no quotes/braces/spaces).
    kind: "env-secret",
    pattern: new RegExp(
      String.raw`(\b(?:key|token|secret|credential|pass(?:word|wd)?|auth(?:orization)?|cookie)\s*[:=]\s*["']?)${VALUE}`,
      "gi",
    ),
    build: (g) => `${g[1] ?? ""}${marker("env-secret")}`,
  },
]

/**
 * Replaces secret-looking material with `[REDACTED:<kind>]`. Normal prose, dates,
 * amounts and ordinary identifiers are left alone.
 */
export function redactSecrets(input: string, enabled = true): RedactionResult {
  if (!enabled) return { text: input, count: 0, kinds: [] }

  let text = input
  let count = 0
  const kinds: string[] = []

  for (const rule of RULES) {
    const matches = text.match(rule.pattern)
    if (!matches || matches.length === 0) continue
    count += matches.length
    if (!kinds.includes(rule.kind)) kinds.push(rule.kind)
    text = text.replace(rule.pattern, (...args: unknown[]) => {
      // replace() passes match, g1..gn, offset, string; capture groups only.
      const groups = args.slice(0, -2) as string[]
      return rule.build(groups)
    })
  }

  return { text, count, kinds }
}