import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import { registerCommands } from "../src/integration/commands.js"
import { createHintController } from "../src/integration/hint.js"
import { readOptions } from "../src/options.js"
import { expertPaths } from "../src/storage/paths.js"

const root = await mkdtemp(join(tmpdir(), "experts-cmd-"))

interface Captured {
  execute?: (input: { sessionID: string; prompt: { text: string }; delivery: unknown }) => Promise<void>
  synthetics: string[]
}

const captured: Captured = { synthetics: [] }

const storageStore = new Map<string, unknown>()
const instructions: Array<{ key: string; value: unknown }> = []

const REMEMBER_ANSWER = [
  "## Zusammenfassung",
  "Kunde will SAP-Mahnung nach 30 Tagen.",
  "",
  "## Merken (wörtlich)",
  "- Mahnung nach 30 Tagen.",
].join("\n")

const ctx = {
  command: {
    transform: async (callback: (editor: { add: (def: { execute: Captured["execute"] }) => void }) => void) => {
      callback({
        add: (definition) => {
          captured.execute = definition.execute
        },
      })
      return { dispose: async () => {} }
    },
  },
  session: {
    synthetic: async (input: { text: string }) => {
      captured.synthetics.push(input.text)
    },
    context: async () => [
      { type: "user", text: "Bitte merken: Mahnung nach 30 Tagen." },
      { type: "assistant", content: [{ type: "text", text: "Erledigt." }] },
      { type: "synthetic", text: "ignoriert" },
    ],
    get: async () => ({ model: { providerID: "anthropic", id: "claude-sonnet-5-5" } }),
    instructions: {
      entry: {
        list: async () => [...instructions],
        put: async (input: { key: string; value: unknown }) => {
          const index = instructions.findIndex((entry) => entry.key === input.key)
          if (index === -1) instructions.push({ key: input.key, value: input.value })
          else instructions[index]! = { key: input.key, value: input.value }
        },
        remove: async (input: { key: string }) => {
          const index = instructions.findIndex((entry) => entry.key === input.key)
          if (index !== -1) instructions.splice(index, 1)
        },
      },
    },
  },
  storage: {
    get: async (key: string) => storageStore.get(key),
    set: async (key: string, value: unknown) => {
      storageStore.set(key, value)
    },
    remove: async (key: string) => {
      storageStore.delete(key)
    },
    scan: async () => ({ entries: [...storageStore].map(([key, value]) => ({ key, value })) }),
  },
  experimental: {
    generate: {
      text: async ({ prompt }: { prompt: string }) => {
        if (prompt.includes("Speicher-Worker")) return { text: REMEMBER_ANSWER }
        if (prompt.includes("Lern-Worker")) {
          return { text: '[{"op":"add","topic":"Mahnwesen","text":"- Mahnung nach 30 Tagen","kind":"practice"}]' }
        }
        if (prompt.includes("Review-Worker")) return { text: '[{"op":"update","id":"m-1","text":"- Kurz"}]' }
        return { text: "unbekannter Worker" }
      },
    },
  },
  skill: { reload: async () => {} },
} as unknown as Plugin.Context

function lastSynthetic(): string {
  const text = captured.synthetics.at(-1)
  assert.ok(text, "keine Synthetic-Message")
  const match = text.match(/<<<EXPERTS\n([\s\S]*?)\nEXPERTS>>>/)
  assert.ok(match?.[1], "Marker fehlen")
  return match[1]!
}

async function run(text: string): Promise<string> {
  const execute = captured.execute
  assert.ok(execute, "Command nicht registriert")
  captured.synthetics = []
  await execute({ sessionID: "ses_test" as never, prompt: { text } as never, delivery: "idle" as never })
  return lastSynthetic()
}

try {
  const options = readOptions({ root })

  // Direct controller tests: threshold semantics and cleanup.
  {
    const controller = createHintController(ctx, { ...options, hintAfter: 2 })
    await controller.onPrompt("s-hint")
    assert.equal(instructions.length, 0, "no hint below threshold")
    await controller.onPrompt("s-hint")
    assert.equal(instructions.length, 1, "hint at threshold")
    assert.equal(String((instructions[0] as { key: string }).key), "experts.hint")
    await controller.onClean("s-hint")
    assert.equal(instructions.length, 0, "hint removed after clean")
    assert.equal(await ctx.storage.get("experts.hint.s-hint"), undefined, "counter deleted after clean")
  }

  await registerCommands(ctx, options)

  const created = await run("new billing Billing")
  assert.match(created, /angelegt: billing/)

  const remembered = await run("remember @billing")
  assert.match(remembered, /Vorschlag remember-billing-/)
  assert.match(remembered, /\/expert apply remember-billing-/)
  assert.equal(await ctx.storage.get("experts.hint.ses_test"), undefined, "remember räumt den Zähler ab")
  const rememberId = remembered.match(/(remember-billing-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f]{6})/)![1]!

  const listed = await run("proposals")
  assert.ok(listed.includes(rememberId))
  assert.ok(listed.includes("offene Vorschläge"))

  const applied = await run(`apply ${rememberId}`)
  assert.match(applied, /angewendet \(remember, billing\)/)
  const memory = await readFile(expertPaths(root, "billing").memory, "utf8")
  assert.match(memory, /Sitzung vom \d{4}-\d{2}-\d{2}/)
  assert.match(await readFile(expertPaths(root, "billing").events, "utf8"), /type=apply:remember/)

  const memorized = await run("memorize billing")
  assert.match(memorized, /Vorschlag memorize-billing-/)
  const memorizeId = memorized.match(/(memorize-billing-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f]{6})/)![1]!
  const memorizeApplied = await run(`apply ${memorizeId}`)
  assert.match(memorizeApplied, /angewendet \(memorize, billing\)/)
  const afterMemorize = await readFile(expertPaths(root, "billing").memory, "utf8")
  assert.match(afterMemorize, /Mahnung nach 30 Tagen/)

  const reviewed = await run("review billing wording")
  assert.match(reviewed, /Vorschlag review-billing-/)
  const reviewId = reviewed.match(/(review-billing-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f]{6})/)![1]!
  assert.match(await run(`apply ${reviewId}`), /angewendet \(review, billing\)/)

  const rejectedRemember = await run("remember @billing")
  const rejectId = rejectedRemember.match(/(remember-billing-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f]{6})/)![1]!
  const rejected = await run(`reject ${rejectId}`)
  assert.match(rejected, /verworfen/)
  assert.ok(!(await run("proposals")).includes(rejectId))

  // History/undo (M4): zweiter, isolierter Experte — der Hauptfluss bleibt unberührt.
  await run("new refunds Refunds")
  const rememberRefunds = await run("remember @refunds")
  const rememberRefundsId = rememberRefunds.match(/(remember-refunds-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f]{6})/)![1]!
  await run(`apply ${rememberRefundsId}`)

  const historyOut = await run("history refunds")
  assert.match(historyOut, /Snapshots von "refunds"/)
  const snapshotId = historyOut.match(/^\s{2}(\S+)\s{2}\S+/m)?.[1]
  assert.ok(snapshotId, "Snapshot-ID in der Chronologie")

  const undone = await run(`undo refunds ${snapshotId}`)
  assert.match(undone, /zurückgesetzt/)
  const afterUndo = await readFile(expertPaths(root, "refunds").memory, "utf8")
  assert.doesNotMatch(afterUndo, /Mahnung nach 30 Tagen/, "undo stellt den Zustand vor dem letzten Schreibzug wieder her")

  const emptyHistory = await run("history refunds")
  assert.match(emptyHistory, /Keine Snapshots/)
  const emptyUndo = await run("undo refunds")
  assert.match(emptyUndo, /keine Snapshots/)

  const list = await run("list")
  assert.match(list, /billing/)
  const help = await run("help")
  assert.match(help, /\/expert remember @<name>/)

  console.log("command smoke ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
