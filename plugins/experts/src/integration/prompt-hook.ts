import type { Plugin } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"
import { expertExists, listNameDirs } from "../storage/paths.js"
import { createHintController } from "./hint.js"

type Context = Plugin.Context

export interface MentionRewrite {
  text: string
  experts: string[]
}

const MENTION = /(^|[\s([{,;:!?"'`])@([a-z0-9][a-z0-9-]{1,40})(?![a-z0-9._/-])/gi

/**
 * Rewrites known `@name` mentions to `expert:<name>` so OpenCode does not try to
 * resolve them as files. Unknown mentions stay untouched and keep file semantics.
 */
export function rewriteExpertMentions(text: string, names: ReadonlySet<string>): MentionRewrite {
  const experts = new Set<string>()
  const rewritten = text.replace(MENTION, (match, prefix: string, raw: string) => {
    const name = raw.toLowerCase()
    if (!names.has(name)) return match
    experts.add(name)
    return `${prefix}expert:${name}`
  })
  return { text: rewritten, experts: [...experts] }
}

export async function registerPromptHook(ctx: Context, options: ExpertOptions): Promise<void> {
  const hint = createHintController(ctx, options)
  await ctx.session.hook("prompt", async (event) => {
    await hint.onPrompt(event.sessionID)

    const names = new Set(listNameDirs(options.root).filter((name) => expertExists(options.root, name)))
    if (names.size === 0) return

    const { text, experts } = rewriteExpertMentions(event.prompt.text, names)
    if (experts.length === 0) return

    event.prompt.text = text
    event.metadata = { ...(event.metadata ?? {}), experts }
  })
}