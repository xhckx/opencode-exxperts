import type { Plugin } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"
import type { ModelLike } from "../domain/consult.js"
import type {
  ConsultInput,
  GetInput,
  MemorizeInput,
  ProposalsInput,
  RemoveInput,
  RememberInput,
  ReviewInput,
  UpdateInput,
} from "../rpc.js"
import {
  createExpert,
  getExpert,
  listExperts,
  removeExpert,
  updateExpert,
} from "../domain/registry.js"
import { consultExpert } from "../domain/consult.js"
import {
  applyProposal,
  proposalsFor,
  rejectProposal,
  type LifecycleDeps,
} from "../domain/lifecycle/shared.js"
import { remember } from "../domain/lifecycle/remember.js"
import { memorize } from "../domain/lifecycle/memorize.js"
import { review } from "../domain/lifecycle/review.js"
import { buildTranscript, renderTranscript } from "./transcript.js"
import { redactedGenerate } from "../generate.js"
import { readMemory } from "../storage/memory.js"
import { readArchiveFile } from "../storage/archive.js"
import { expertPaths } from "../storage/paths.js"

type Context = Plugin.Context

/** Event names the GUI subscribes to; kept in sync with the contract in `../rpc.ts`. */
type EventName = "changed" | "proposals"
type Emit = (name: EventName, data: Record<string, unknown>) => Promise<void>

/**
 * Server-side RPC handlers for the experts plugin (SPEC §8).
 *
 * The contract's schemas are plain JSON Schema objects, so the host types every
 * handler input and output as `unknown`; each handler casts to its DTO here.
 *
 * Every handler routes through the domain ops; the model call is wrapped in
 * `redactedGenerate`, so redaction (SPEC §10) applies before any generate call
 * and no handler can bypass it.
 */
export function createRpcHandlers(ctx: Context, options: ExpertOptions, emit: Emit) {
  const root = options.root

  async function sessionModel(sessionID: string | undefined): Promise<ModelLike | undefined> {
    if (!sessionID) return undefined
    try {
      const session = await ctx.session.get({ sessionID: sessionID as never })
      return session.model
    } catch {
      return undefined
    }
  }

  function guard() {
    return redactedGenerate(
      (request) => ctx.experimental.generate.text(request),
      options.redactSecrets,
    )
  }

  async function deps(sessionID?: string): Promise<LifecycleDeps> {
    const model = await sessionModel(sessionID)
    return {
      root,
      options,
      generate: guard().generate,
      ...(model ? { sessionModel: model } : {}),
    }
  }

  return {
    async list(_raw: unknown): Promise<unknown> {
      return { experts: await listExperts(root) }
    },

    async get(raw: unknown): Promise<unknown> {
      const { name } = raw as GetInput
      const detail = await getExpert(root, name)
      const paths = expertPaths(root, detail.name)
      const [memory, archive] = await Promise.all([
        readMemory(paths.memory, detail.title),
        readArchiveFile(paths.archive),
      ])
      return { expert: detail, memory, archive }
    },

    async create(raw: unknown): Promise<unknown> {
      const input = raw as {
        title: string
        name?: string
        description?: string
        instructions?: string
        model?: string
      }
      const expert = await createExpert(root, {
        title: input.title,
        name: input.name || undefined,
        description: input.description || undefined,
        instructions: input.instructions || undefined,
        model: input.model || null,
      })
      await emit("changed", { name: expert.name })
      return { name: expert.name }
    },

    async update(raw: unknown): Promise<unknown> {
      const { name, patch } = raw as UpdateInput
      await updateExpert(root, name, {
        title: patch.title,
        description: patch.description,
        instructions: patch.instructions,
        model: patch.model,
      })
      await emit("changed", { name })
      return { ok: true as const }
    },

    async remove(raw: unknown): Promise<unknown> {
      const { name } = raw as RemoveInput
      await removeExpert(root, name)
      await emit("changed", { name })
      return { ok: true as const }
    },

    async remember(raw: unknown): Promise<unknown> {
      const { name, sessionID, steering } = raw as RememberInput
      let transcript = ""
      if (sessionID) {
        const messages = await ctx.session.context({ sessionID: sessionID as never })
        transcript = renderTranscript(buildTranscript(messages))
      }
      const outcome = await remember({
        deps: await deps(sessionID),
        name,
        transcript,
        steering,
      })
      await emit("proposals", { name, proposalId: outcome.proposalId, action: "created" })
      return { proposalId: outcome.proposalId }
    },

    async memorize(raw: unknown): Promise<unknown> {
      const { name } = raw as MemorizeInput
      const outcome = await memorize({ deps: await deps(undefined), name })
      await emit("proposals", { name, proposalId: outcome.proposalId, action: "created" })
      return { proposalId: outcome.proposalId }
    },

    async review(raw: unknown): Promise<unknown> {
      const { name, depth } = raw as ReviewInput
      if (depth !== "wording" && depth !== "wording+archive") {
        throw new Error(`Unknown review depth: ${String(depth)}`)
      }
      const outcome = await review({ deps: await deps(undefined), name, depth })
      await emit("proposals", { name, proposalId: outcome.proposalId, action: "created" })
      return { proposalId: outcome.proposalId }
    },

    async proposals(raw: unknown): Promise<unknown> {
      const { name } = (raw ?? {}) as ProposalsInput
      const list = await proposalsFor(await deps(undefined), name)
      return {
        proposals: list.map((proposal) => ({
          id: proposal.id,
          name: proposal.name,
          action: proposal.action,
          created: proposal.created,
          summary: proposal.summary,
          ...(proposal.depth ? { depth: proposal.depth } : {}),
        })),
      }
    },

    async apply(raw: unknown): Promise<unknown> {
      const { proposalId } = raw as { proposalId: string }
      const result = await applyProposal(await deps(undefined), proposalId)
      await emit("proposals", { name: result.name, proposalId: result.proposalId, action: "applied" })
      await emit("changed", { name: result.name })
      return { ok: true as const }
    },

    async reject(raw: unknown): Promise<unknown> {
      const { proposalId } = raw as { proposalId: string }
      const result = await rejectProposal(await deps(undefined), proposalId)
      await emit("proposals", { name: result.name, proposalId: result.proposalId, action: "rejected" })
      return { ok: true as const }
    },

    async consult(raw: unknown): Promise<unknown> {
      const { name, question, sessionID } = raw as ConsultInput
      const answer = await consultExpert({
        root,
        options,
        name,
        question,
        sessionModel: await sessionModel(sessionID),
        generate: guard().generate,
      })
      return { text: answer.text }
    },
  }
}