/**
 * Shared RPC contract for the experts plugin (SPEC §8).
 *
 * This module is PURE: definition object, DTO interfaces and JSON schemas only,
 * no domain or Node imports, so the GUI bundle never pulls server code.
 *
 * The server half registers handlers against this definition
 * (`ctx.rpc.register(Experts, handlers)`); the GUI half builds a typed client
 * from it (`ctx.client.rpc(Experts)`). Both halves import this module.
 */

/** Plain JSON Schema fragment; the host accepts an open record. */
export interface RpcSchema {
  [x: string]: unknown
}

function obj(properties: Record<string, RpcSchema>, required: readonly string[] = []): RpcSchema {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }
}

function str(description: string): RpcSchema {
  return { type: "string", description }
}

/** Optional string field: same schema, description notes optionality. */
function strOpt(description: string): RpcSchema {
  return { type: "string", description: `${description} (optional)` }
}

/** Open object schema: any JSON object passes validation. */
function jsonSchema(): RpcSchema {
  return { type: "object", properties: {}, additionalProperties: true }
}

/**
 * Event value schemas: the host requires the `type: "object"` literal, unlike
 * method schemas where a plain open record suffices.
 */
export interface EventObjectSchema {
  readonly [x: string]: unknown
  readonly type: "object"
  readonly properties: Record<string, RpcSchema>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean
}

function eventObj(properties: Record<string, RpcSchema>, required: readonly string[] = []): EventObjectSchema {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }
}

// ---- structural DTOs (plain JSON in, plain JSON out) ----

export interface MemoryStats {
  notes: number
  openItems: number
  waiting: number
  chronos: number
  tokens: number
}

export interface ExpertSummary {
  name: string
  title: string
  description: string
  model: string | null
  updated: string
  memory: MemoryStats
}

export interface ExpertDetail extends ExpertSummary {
  instructions: string
  memoryText: string
  chronos: string[]
}

export interface RecallRow {
  date: string | null
  source: string
  text: string
  id?: string
}

export interface RecallResult {
  name: string
  query: string
  rows: RecallRow[]
  total: number
}

export interface ProposalSummary {
  id: string
  name: string
  action: string
  created: string
  summary: string
  depth?: "wording" | "wording+archive"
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

// ---- method input/output types (for typed handlers and clients) ----

export interface ListResult {
  experts: ExpertSummary[]
}

export interface GetInput {
  name: string
}

export interface GetResult {
  expert: ExpertDetail
  memory: string
  archive: string
}

export interface CreateInput {
  title: string
  name: string | undefined
  description: string | undefined
  instructions: string | undefined
  model: string | undefined
}

export interface UpdateInput {
  name: string
  patch: {
    title: string | undefined
    description: string | undefined
    instructions: string | undefined
    model: string | undefined
  }
}

export interface RemoveInput {
  name: string
}

export interface RememberInput {
  name: string
  sessionID: string | undefined
  steering: string | undefined
}

export interface MemorizeInput {
  name: string
}

export interface ReviewInput {
  name: string
  depth: "wording" | "wording+archive"
}

export interface ProposalsInput {
  name: string | undefined
}

export interface ApplyInput {
  proposalId: string
}

export interface RejectInput {
  proposalId: string
}

export interface ConsultInput {
  name: string
  question: string
  sessionID: string | undefined
}

// ---- the contract ----

export const Experts = {
  id: "experts",
  methods: {
    list: {
      input: obj({}),
      output: obj({ experts: { type: "array", items: { ...jsonSchema() } } }),
    },
    get: {
      input: obj({ name: str("Expert identifier, e.g. \"billing\"") }, ["name"]),
      output: obj({
        expert: { ...jsonSchema() },
        memory: { type: "string", description: "Raw memory.md content" },
        archive: { type: "string", description: "Raw archive.md content" },
      }),
    },
    create: {
      input: obj(
        {
          title: str("Display title, e.g. \"Billing\""),
          name: strOpt("Unique identifier, e.g. \"billing\". When omitted, derived from the title."),
          description: str("What this expert knows, e.g. \"Invoicing and E-Rechnung (ZUGFeSeX, XRechnung, GoBD).\""),
          instructions: str("Per-expert system prompt, e.g. \"You are an expert for German accounting…\""),
          model: { ...strOpt("Optional model reference, e.g. (provider/model). When omitted, falls back to the app default.") },
        },
        ["title"],
      ),
      output: obj({ name: str("Name (identifier) of the created expert") }),
    },
    update: {
      input: obj(
        {
          name: str("Name (identifier) of the expert to update"),
          patch: obj({
            title: { ...strOpt("New display title, when provided") },
            description: { ...strOpt("New description, when provided") },
            instructions: { ...strOpt("New per-expert system prompt, when provided") },
            model: { ...strOpt("New model reference, when provided") },
          }),
        },
        ["name", "patch"],
      ),
      output: obj({ ok: { type: "boolean", const: true } }),
    },
    remove: {
      input: obj({ name: str("Name (identifier) of the expert to remove") }, ["name"]),
      output: obj({ ok: { type: "boolean", const: true } }),
    },
    remember: {
      input: obj(
        {
          name: str("Name (identifier) of the expert to learn from"),
          sessionID: { ...strOpt("Using an specific sessionID this allows to submit user feedback from that session") },
          steering: { ...strOpt("Steering values for the expert") },
        },
        ["name"],
      ),
      output: obj({ proposalId: str("ID of the resulting proposal") }),
    },
    memorize: {
      input: obj({ name: str("Name (identifier) of the expert to memorize with remember") }, ["name"]),
      output: obj({ proposalId: str("ID of the resulting proposal") }),
    },
    review: {
      input: obj(
        {
          name: str("Name (identifier) of the expert to review"),
          depth: {
            type: "string",
            description: "How deep to review",
            enum: ["wording", "wording+archive"],
          },
        },
        ["name", "depth"],
      ),
      output: obj({ proposalId: str("ID of the resulting review proposal") }),
    },
    proposals: {
      input: obj({ name: strOpt("Name (identifier) of the expert to retrieve proposals for. Omit for all experts") }),
      output: obj({ proposals: { type: "array", items: { ...jsonSchema() } } }),
    },
    apply: {
      input: obj({ proposalId: str("ID of the proposal to apply (taken from proposals list)") }, ["proposalId"]),
      output: obj({ ok: { type: "boolean", const: true } }),
    },
    reject: {
      input: obj({ proposalId: str("ID of the proposal to reject (taken from proposals list)") }, ["proposalId"]),
      output: obj({ ok: { type: "boolean", const: true } }),
    },
    consult: {
      input: obj(
        {
          name: str("Name (identifier) of the expert to consult"),
          question: str("Question to ask the expert"),
          sessionID: { ...strOpt("Using an specific sessionID for this conversation") },
        },
        ["name", "question"],
      ),
      output: obj({
        text: { type: "string", description: "The expert's answer" },
      }),
    },
  },
  events: {
    changed: {
      schema: eventObj(
        {
          name: str("Name (identifier) of the expert that changed"),
        },
        ["name"],
      ),
    },
    proposals: {
      schema: eventObj(
        {
          name: str("Name (identifier) of the expert the proposal belongs to"),
          proposalId: str("ID of the proposal"),
          action: {
            type: "string",
            description: "What happened to the proposal",
            enum: ["created", "applied", "rejected"],
          } as RpcSchema,
        },
        ["name", "proposalId", "action"],
      ),
    },
  },
} as const