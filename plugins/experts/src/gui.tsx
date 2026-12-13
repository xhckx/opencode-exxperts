/**
 * GUI half of the experts plugin (SPEC §9).
 *
 * Two surfaces, one contract:
 * - a Settings page (`experts`) to manage experts, review their memory and
 *   settle proposals;
 * - a side panel to recall and consult an expert read-only.
 *
 * All data flows through the shared RPC contract in `./rpc.ts`; results are
 * cast to the contract's DTOs because plain JSON Schemas resolve to `unknown`.
 * Invalidation runs through the `changed` and `proposals` events.
 */

import { For, Show, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { Plugin, SettingsPage, Panel } from "@opencode/plugin/gui"
import type { Context } from "@opencode/plugin/gui"
import { Experts } from "./rpc.js"
import type {
  ConsultResult,
  ExpertSummary,
  MemoryStats,
  ProposalSummary,
  RecallRow,
} from "./rpc.js"

// ---- the client, typed against the contract's shapes ----

interface ExpertsClient {
  list: (input?: Record<string, unknown>) => Promise<unknown>
  get: (input: { name: string }) => Promise<unknown>
  create: (input: Record<string, unknown>) => Promise<unknown>
  update: (input: { name: string; patch: Record<string, unknown> }) => Promise<unknown>
  remove: (input: { name: string }) => Promise<unknown>
  remember: (input: { name: string; sessionID?: string; steering?: string }) => Promise<unknown>
  memorize: (input: { name: string }) => Promise<unknown>
  review: (input: { name: string; depth: "wording" | "wording+archive" }) => Promise<unknown>
  proposals: (input?: { name?: string }) => Promise<unknown>
  apply: (input: { proposalId: string }) => Promise<unknown>
  reject: (input: { proposalId: string }) => Promise<unknown>
  consult: (input: { name: string; question: string; sessionID?: string }) => Promise<unknown>
  events: {
    on: (
      name: "changed" | "proposals",
      handler: (event: { data?: Record<string, unknown> }) => void | Promise<void>,
    ) => () => void
  }
}

function api(ctx: Context): ExpertsClient {
  return (ctx.client.rpc as unknown as (definition: unknown) => ExpertsClient)(Experts)
}

interface ExpertDetail {
  name: string
  title: string
  description: string
  model: string | null
  updated: string
  instructions: string
  memory: MemoryStats
  memoryText: string
  archive: string
  chronos: string[]
}

interface GetResult {
  expert: ExpertDetail
  memory: string
  archive: string
}

// ---- shared UI helpers ----

function row(ctx: Context, label: string, children: JSX.Element) {
  return (
    <div style={{ display: "flex", "align-items": "center", gap: "8px", padding: "6px 0" }}>
      <span style={{ "min-width": "120px", "font-weight": "500" }}>{label}</span>
      {children}
    </div>
  )
}

function section(title: string, children: JSX.Element) {
  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "8px", padding: "12px 0" }}>
      <h3 style={{ margin: "0", "font-size": "14px" }}>{title}</h3>
      {children}
    </div>
  )
}

// ---- the settings page ----

function SettingsPageView(props: { ctx: Context }): JSX.Element {
  const ctx = props.ctx
  const rpc = api(ctx)

  const [experts, setExperts] = createSignal<ExpertSummary[]>([])
  const [selected, setSelected] = createSignal<string | null>(null)
  const [detail, setDetail] = createSignal<GetResult | null>(null)
  const [proposals, setProposals] = createSignal<ProposalSummary[]>([])
  const [busy, setBusy] = createSignal(false)

  // form state
  const [title, setTitle] = createSignal("")
  const [name, setName] = createSignal("")
  const [description, setDescription] = createSignal("")
  const [instructions, setInstructions] = createSignal("")
  const [model, setModel] = createSignal("")

  async function refresh() {
    try {
      const list = (await rpc.list({})) as { experts: ExpertSummary[] }
      setExperts(list.experts ?? [])
      const all = (await rpc.proposals({})) as { proposals: ProposalSummary[] }
      setProposals(all.proposals ?? [])
      const current = selected()
      if (current) {
        const got = (await rpc.get({ name: current })) as GetResult
        setDetail(got)
      }
    } catch (error) {
      ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
    }
  }

  function select(next: string | null) {
    setSelected(next)
    if (!next) {
      setDetail(null)
      setTitle("")
      setName("")
      setDescription("")
      setInstructions("")
      setModel("")
      return
    }
    void (async () => {
      try {
        const got = (await rpc.get({ name: next })) as GetResult
        setDetail(got)
        setTitle(got.expert.title)
        setName(got.expert.name)
        setDescription(got.expert.description)
        setInstructions(got.expert.instructions)
        setModel(got.expert.model ?? "")
      } catch (error) {
        ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
      }
    })()
  }

  async function save() {
    setBusy(true)
    try {
      const current = selected()
      if (current) {
        await rpc.update({
          name: current,
          patch: {
            title: title(),
            description: description(),
            instructions: instructions(),
            model: model() || undefined,
          },
        })
      } else {
        const created = (await rpc.create({
          title: title(),
          name: name() || undefined,
          description: description(),
          instructions: instructions(),
          model: model() || undefined,
        })) as { name: string }
        setSelected(created.name)
      }
      await refresh()
    } catch (error) {
      ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    const current = selected()
    if (!current) return
    const ok = await ctx.dialogs.confirm({
      title: `Delete expert "${current}"?`,
      description: "This removes the expert and its memory. This cannot be undone.",
      confirm: "Delete",
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await rpc.remove({ name: current })
      select(null)
      await refresh()
    } catch (error) {
      ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setBusy(false)
    }
  }

  async function settle(proposalId: string, action: "apply" | "reject") {
    setBusy(true)
    try {
      if (action === "apply") await rpc.apply({ proposalId })
      else await rpc.reject({ proposalId })
      await refresh()
    } catch (error) {
      ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setBusy(false)
    }
  }

  onMount(() => {
    void refresh()
    const offChanged = rpc.events.on("changed", () => void refresh())
    const offProposals = rpc.events.on("proposals", () => void refresh())
    onCleanup(() => {
      offChanged()
      offProposals()
    })
  })

  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "16px", padding: "16px" }}>
      <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
        <h2 style={{ margin: "0", "font-size": "18px" }}>Experts</h2>
        <span style={{ color: "gray", "font-size": "12px" }}>
          Persistent, consultable experts with an approval-gated memory
        </span>
      </div>

      {section(
        "Experts",
        <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
          <For each={experts()}>
            {(expert) => (
              <div
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "8px",
                  padding: "6px 8px",
                  border: "1px solid",
                  "border-color": selected() === expert.name ? "default" : "transparent",
                  "border-radius": "6px",
                  cursor: "pointer",
                }}
                onClick={() => select(expert.name)}
              >
                <span style={{ "font-weight": "500" }}>{expert.title}</span>
                <span style={{ color: "gray", "font-size": "12px" }}>{expert.name}</span>
                <span style={{ flex: "1" }} />
                <span style={{ color: "gray", "font-size": "12px" }}>
                  {expert.memory.notes} notes · {expert.memory.openItems} open · {expert.memory.waiting} waiting
                </span>
              </div>
            )}
          </For>
          <Show when={experts().length === 0}>
            <div style={{ color: "gray", "font-size": "12px" }}>No experts yet. Create one below.</div>
          </Show>
        </div>,
      )}

      {section(
        selected() ? `Edit "${selected()}"` : "New expert",
        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          {row(ctx, "Title", (
            <input
              value={title()}
              onInput={(e) => setTitle(e.currentTarget.value)}
              placeholder="Display title, e.g. Billing"
              style={{ flex: "1", padding: "6px 8px" }}
            />
          ))}
          {row(ctx, "Name", (
            <input
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
              disabled={!!selected()}
              placeholder="Unique identifier, e.g. billing"
              style={{ flex: "1", padding: "6px 8px" }}
            />
          ))}
          {row(ctx, "Description", (
            <input
              value={description()}
              onInput={(e) => setDescription(e.currentTarget.value)}
              placeholder="What this expert knows, e.g. Invoicing and E-Rechnung (ZUGFeSeX, XRechnung, GoBD)."
              style={{ flex: "1", padding: "6px 8px" }}
            />
          ))}
          {row(ctx, "Instructions", (
            <input
              value={instructions()}
              onInput={(e) => setInstructions(e.currentTarget.value)}
              placeholder="Per-expert system prompt, e.g. You are an expert for German accounting…"
              style={{ flex: "1", padding: "6px 8px" }}
            />
          ))}
          {row(ctx, "Model", (
            <input
              value={model()}
              onInput={(e) => setModel(e.currentTarget.value)}
              placeholder="Optional model reference, e.g. (provider/model). When omitted, falls back to the app default."
              style={{ flex: "1", padding: "6px 8px" }}
            />
          ))}
          <div style={{ display: "flex", gap: "8px", padding: "6px 0" }}>
            <button
              type="button"
              disabled={busy()}
              onClick={() => void save()}
              style={{ padding: "6px 12px" }}
            >
              {selected() ? "Save" : "Create"}
            </button>
            <Show when={selected()}>
              <button
                type="button"
                disabled={busy()}
                onClick={() => void remove()}
                style={{ padding: "6px 12px", color: "red" }}
              >
                Delete
              </button>
            </Show>
          </div>
        </div>,
      )}

      <Show when={detail()}>
        {(got) => (
          <>
            {section(
              "Memory overview",
              <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                <div style={{ color: "gray", "font-size": "12px" }}>
                  {got().expert.memory.notes} notes · {got().expert.memory.openItems} open items ·{" "}
                  {got().expert.memory.waiting} waiting · {got().expert.memory.chronos} chronos ·{" "}
                  {got().expert.memory.tokens} tokens
                </div>
                <div style={{ "font-family": "monospace", "font-size": "12px", "white-space": "pre-wrap" }}>
                  {got().memory || "(empty memory)"}
                </div>
              </div>,
            )}
            {section(
              "Archive",
              <div style={{ "font-family": "monospace", "font-size": "12px", "white-space": "pre-wrap" }}>
                {got().archive || "(empty archive)"}
              </div>,
            )}
          </>
        )}
      </Show>

      {section(
        "Proposals",
        <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
          <For each={proposals()}>
            {(proposal) => (
              <div
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "8px",
                  padding: "6px 8px",
                  border: "1px solid",
                  "border-radius": "6px",
                }}
              >
                <span style={{ "font-weight": "500" }}>{proposal.name}</span>
                <span style={{ color: "gray", "font-size": "12px" }}>{proposal.action}</span>
                <span style={{ flex: "1", "font-size": "12px" }}>{proposal.summary}</span>
                <button
                  type="button"
                  disabled={busy()}
                  onClick={() => void settle(proposal.id, "apply")}
                  style={{ padding: "2px 8px" }}
                >
                  Apply
                </button>
                <button
                  type="button"
                  disabled={busy()}
                  onClick={() => void settle(proposal.id, "reject")}
                  style={{ padding: "2px 8px" }}
                >
                  Reject
                </button>
              </div>
            )}
          </For>
          <Show when={proposals().length === 0}>
            <div style={{ color: "gray", "font-size": "12px" }}>No proposals.</div>
          </Show>
        </div>,
      )}
    </div>
  )
}

// ---- the side panel ----

const tab = {
  id: "experts",
  title: "Experts",
}

function PanelView(props: { ctx: Context; session: { readonly id: string } }): JSX.Element {
  const ctx = props.ctx
  const rpc = api(ctx)

  const [experts, setExperts] = createSignal<ExpertSummary[]>([])
  const [selected, setSelected] = createSignal<string | null>(null)
  const [query, setQuery] = createSignal("")
  const [recall, setRecall] = createSignal<RecallRow[]>([])
  const [question, setQuestion] = createSignal("")
  const [answer, setAnswer] = createSignal<ConsultResult | null>(null)
  const [busy, setBusy] = createSignal(false)

  async function refresh() {
    try {
      const list = (await rpc.list({})) as { experts: ExpertSummary[] }
      setExperts(list.experts ?? [])
    } catch {
      // the panel stays empty; the settings page shows the error
    }
  }

  async function search() {
    const current = selected()
    if (!current) return
    try {
      const got = (await rpc.get({ name: current })) as GetResult
      const q = query().toLowerCase()
      const lines = `${got.memory}\n${got.archive}`
        .split("\n")
        .filter((line) => q && line.toLowerCase().includes(q))
        .slice(0, 25)
        .map((line) => ({ date: null, source: current, text: line }))
      setRecall(lines)
    } catch (error) {
      ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
    }
  }

  async function ask() {
    const current = selected()
    const q = question().trim()
    if (!current || !q) return
    setBusy(true)
    try {
      const result = (await rpc.consult({ name: current, question: q, sessionID: props.session.id })) as ConsultResult
      setAnswer(result)
    } catch (error) {
      ctx.toast.show({ title: `Experts: ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setBusy(false)
    }
  }

  onMount(() => {
    void refresh()
    const offChanged = rpc.events.on("changed", () => void refresh())
    onCleanup(() => {
      offChanged()
    })
  })

  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: "12px" }}>
      <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
        <h3 style={{ margin: "0", "font-size": "14px" }}>Experts</h3>
        <span style={{ flex: "1" }} />
        <button type="button" onClick={() => void refresh()} style={{ padding: "2px 8px" }}>
          Refresh
        </button>
      </div>

      <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
        <For each={experts()}>
          {(expert) => (
            <div
              style={{
                display: "flex",
                "align-items": "center",
                gap: "8px",
                padding: "4px 8px",
                border: "1px solid",
                "border-color": selected() === expert.name ? "default" : "transparent",
                "border-radius": "6px",
                cursor: "pointer",
              }}
              onClick={() => setSelected(expert.name)}
            >
              <span style={{ "font-weight": selected() === expert.name ? "600" : "400" }}>{expert.title}</span>
              <span style={{ color: "gray", "font-size": "12px" }}>{expert.name}</span>
            </div>
          )}
        </For>
        <Show when={experts().length === 0}>
          <div style={{ color: "gray", "font-size": "12px" }}>No experts. Create one in Settings.</div>
        </Show>
      </div>

      {section(
        "Recall",
        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <input
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void search()
            }}
            placeholder="Search memory and archive"
            style={{ padding: "6px 8px" }}
          />
          <Show
            when={recall().length > 0}
            fallback={<div style={{ color: "gray", "font-size": "12px" }}>No matches.</div>}
          >
            <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
              <For each={recall()}>
                {(line) => (
                  <div style={{ "font-size": "12px", "white-space": "pre-wrap" }}>{line.text}</div>
                )}
              </For>
            </div>
          </Show>
        </div>,
      )}

      {section(
        "Consult",
        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <input
            value={question()}
            onInput={(e) => setQuestion(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void ask()
            }}
            placeholder="Ask an expert"
            style={{ padding: "6px 8px" }}
          />
          <button
            type="button"
            disabled={busy() || !selected()}
            onClick={() => void ask()}
            style={{ padding: "6px 12px" }}
          >
            Ask
          </button>
          <Show when={answer()}>
            {(result) => (
              <div style={{ "font-size": "12px" }}>
                <div style={{ color: "gray", "font-size": "11px" }}>
                  {result().title} ({result().name}) · {result().model ?? "app default"}
                </div>
                <ctx.ui.Markdown text={result().text} />
              </div>
            )}
          </Show>
        </div>,
      )}
    </div>
  )
}

// ---- registration ----

export default Plugin.define({
  setup(ctx) {
    ctx.add(SettingsPage, {
      id: "experts",
      title: "Experts",
      icon: "brain",
      entries: [{ id: "experts", title: "Experts", description: "Manage experts, memory and proposals" }],
      render: () => <SettingsPageView ctx={ctx} />,
    })

    ctx.add(Panel, {
      id: "experts",
      region: "side",
      list: () => [tab],
      render: (props) => <PanelView ctx={ctx} session={props.session} />,
    })
  },
})