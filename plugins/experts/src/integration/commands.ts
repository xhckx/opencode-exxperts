import type { Plugin } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"
import {
  createExpert,
  getExpert,
  listExperts,
  removeExpert,
  type ExpertSummary,
} from "../domain/registry.js"
import { ExpertError, expertPaths, isName } from "../storage/paths.js"
import { effectiveBudgetTokens } from "../storage/maintenance.js"
import { applyProposal, proposalsFor, rejectProposal, snapshotSummary, undo, type LifecycleDeps } from "../domain/lifecycle/shared.js"
import { remember } from "../domain/lifecycle/remember.js"
import { memorize } from "../domain/lifecycle/memorize.js"
import { review, type ReviewDepth } from "../domain/lifecycle/review.js"
import { buildTranscript, renderTranscript } from "./transcript.js"
import { redactedGenerate, redactionNote } from "../generate.js"
import { createHintController } from "./hint.js"

type Context = Plugin.Context

const HELP = [
  "Experten — Befehle:",
  "  /expert list                     Alle Experten mit Füllstand",
  "  /expert show <name>              Definition, Memory-Zähler, Chronos",
  "  /expert new <name> [title]       Neuen Experten anlegen",
  "  /expert edit <name>              Pfad der EXPERT.md anzeigen",
  "  /expert remove <name>           In den Papierkorb verschieben",
  "",
  "Lernen (Vorschlag → Freigabe → Schreiben):",
  "  /expert remember @<name> [Hinweis]  Session als Waiting Conversation vorschlagen",
  "  /expert memorize <name>          Waiting Conversations zu Notes verdichten",
  "  /expert review <name> [wording|wording+archive]  Notes glätten",
  "  /expert proposals [name]        Offene Vorschläge anzeigen",
  "  /expert apply <id>              Vorschlag schreiben (Memory + Archiv)",
  "  /expert reject <id>             Vorschlag verwerfen",
  "  /expert undo [<name>]           Letzten Memory-Schreibzug zurückrollen (Snapshot)",
  "  /expert history <name>         Snapshots eines Experten anzeigen",
  "",
  "  /expert help                    Diese Übersicht",
  "",
  "Konsultieren: @<name> im Prompt oder die Tools expert_list, expert_consult, expert_recall.",
].join("\n")

function formatMemory(summary: ExpertSummary, options: ExpertOptions): string {
  const { notes, openItems, waiting, tokens } = summary.memory
  const model = summary.model ?? options.defaultModel ?? "Session-Modell"
  return `${notes} Notes · ${openItems} Open · ${waiting} Waiting · ~${tokens}/${effectiveBudgetTokens(options.root, summary.name, options)} Tokens · Modell: ${model}`
}

function formatList(experts: ExpertSummary[], options: ExpertOptions): string {
  if (experts.length === 0) {
    return "Noch keine Experten. Lege einen an mit /expert new <name> [title]."
  }
  const width = Math.max(...experts.map((expert) => expert.name.length))
  const lines = experts.map((expert) => {
    const name = expert.name.padEnd(width)
    const description = expert.description ? ` — ${expert.description}` : ""
    return `  ${name}  ${expert.title}${description}\n${" ".repeat(width + 4)}${formatMemory(expert, options)}`
  })
  return [`${experts.length} Experte(n):`, ...lines].join("\n")
}

function formatShow(expert: Awaited<ReturnType<typeof getExpert>>, options: ExpertOptions): string {
  const lines = [
    `${expert.title} (${expert.name})`,
    expert.description || "(keine Beschreibung)",
    `Stand: ${expert.updated} · ${formatMemory(expert, options)}`,
  ]
  if (expert.instructions.trim()) {
    const preview = expert.instructions.trim().split("\n").slice(0, 12).join("\n")
    lines.push("", "Instructions:", preview + (expert.instructions.trim().split("\n").length > 12 ? "\n…" : ""))
  }
  if (expert.chronos.length > 0) {
    lines.push("", "Chronos:", ...expert.chronos.slice(-5).map((entry) => `  · ${entry}`))
  }
  return lines.join("\n")
}

/** `/expert …` arrives either as the raw arguments or with the command prefix. */
export function parseArguments(text: string): string[] {
  let body = text.trim()
  const prefix = body.match(/^\/?expert(?:\s+|$)/i)
  if (prefix) body = body.slice(prefix[0].length).trim()
  if (!body) return []
  return body.match(/"[^"]*"|'[^']*'|\S+/g)?.map((token) => token.replace(/^["']|["']$/g, "")) ?? []
}

async function resolveSessionModel(ctx: Context, sessionID: string) {
  try {
    const session = await ctx.session.get({ sessionID: sessionID as never })
    return session.model
  } catch {
    return undefined
  }
}

function approvalHint(proposalId: string): string {
  return [
    "Nichts gespeichert. Prüfen mit /expert proposals, dann:",
    `  /expert apply ${proposalId}   schreibt die Änderungen`,
    `  /expert reject ${proposalId}  verwirft den Vorschlag`,
  ].join("\n")
}

async function executeCommand(
  ctx: Context,
  deps: LifecycleDeps,
  raw: string,
  sessionID: string,
  onChange: () => Promise<void>,
): Promise<string> {
  const args = parseArguments(raw)
  const [sub = "help", ...rest] = args
  const options = deps.options
  const root = deps.root

  switch (sub.toLowerCase()) {
    case "help":
      return HELP

    case "list":
      return formatList(await listExperts(root), options)

    case "show": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert show <name>"
      return formatShow(await getExpert(root, name), options)
    }

    case "new": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert new <name> [title]"
      const title = rest.slice(1).join(" ").trim() || name
      const created = await createExpert(root, { title, name })
      await onChange()
      return `Experte "${created.title}" angelegt: ${created.name}\n${formatMemory(created, options)}\nDatei: ${expertPaths(root, created.name).expert}`
    }

    case "edit": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert edit <name>"
      const expert = await getExpert(root, name)
      return `EXPERT.md für "${expert.title}":\n${expertPaths(root, expert.name).expert}`
    }

    case "remove": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert remove <name>"
      const expert = await getExpert(root, name)
      const target = await removeExpert(root, expert.name)
      await onChange()
      return `Experte "${expert.title}" verschoben nach:\n${target}`
    }

    case "remember": {
      const mention = args.find((token) => token.startsWith("@"))
      const nameToken = mention ?? (rest[0] && isName(rest[0]) ? rest[0] : undefined)
      if (!nameToken) return "Nutzung: /expert remember @<name> [Hinweis]"
      const name = nameToken.replace(/^@/, "").toLowerCase()
      const steering = rest.filter((token) => token !== nameToken).join(" ").trim()

      const messages = await ctx.session.context({ sessionID: sessionID as never })
      const transcript = renderTranscript(buildTranscript(messages))
      const outcome = await remember({ deps, name, transcript, steering: steering || undefined })
      // Nach einem remember beginnt der Zähler von vorn (§7.5).
      await createHintController(ctx, options).onClean(sessionID)

      return [
        `Vorschlag ${outcome.proposalId} erstellt (remember für ${outcome.name}).`,
        `Zusammenfassung: ${outcome.summary.replace(/\s+/g, " ").slice(0, 300)}`,
        `Merksätze: ${outcome.statements.length} · Waiting: ${outcome.waitingCount}/${outcome.waitingLimit}` +
          (outcome.redactions > 0 ? ` · Secrets redigiert: ${outcome.redactions}` : ""),
        approvalHint(outcome.proposalId),
      ].join("\n")
    }

    case "memorize": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert memorize <name>"
      const outcome = await memorize({ deps, name })
      return [
        `Vorschlag ${outcome.proposalId} erstellt (memorize für ${outcome.name}).`,
        `${outcome.conversations} Conversation(s) verdichtet, ~${outcome.tokens}/${effectiveBudgetTokens(options.root, outcome.name, options)} Tokens` +
          (outcome.remaining > 0 ? `, ${outcome.remaining} bleiben offen` : ""),
        outcome.applied.length > 0 ? `Ops: ${outcome.applied.slice(0, 10).join("; ")}` : "Ops: keine",
        outcome.archived > 0 ? `Archiv: ${outcome.archived} Einträge vorgeschlagen` : "Archiv: unverändert",
        outcome.warnings.length > 0 ? `Hinweise: ${outcome.warnings.slice(0, 3).join("; ")}` : "",
        approvalHint(outcome.proposalId),
      ]
        .filter((line) => line !== "")
        .join("\n")
    }

    case "review": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert review <name> [wording|wording+archive]"
      const depth = (rest[1] ?? "wording").toLowerCase()
      if (depth !== "wording" && depth !== "wording+archive") {
        return 'Nutzung: /expert review <name> [wording|wording+archive]'
      }
      const outcome = await review({ deps, name, depth: depth as ReviewDepth })
      return [
        `Vorschlag ${outcome.proposalId} erstellt (review ${outcome.depth} für ${outcome.name}).`,
        outcome.applied.length > 0 ? `Ops: ${outcome.applied.slice(0, 10).join("; ")}` : "Ops: keine",
        outcome.archived > 0 ? `Archiv: ${outcome.archived} Einträge vorgeschlagen` : "Archiv: unverändert",
        outcome.warnings.length > 0 ? `Hinweise: ${outcome.warnings.slice(0, 3).join("; ")}` : "",
        approvalHint(outcome.proposalId),
      ]
        .filter((line) => line !== "")
        .join("\n")
    }

    case "apply": {
      const id = rest[0]
      if (!id) return "Nutzung: /expert apply <proposalId>"
      const result = await applyProposal(deps, id)
      return [
        `Proposal ${result.proposalId} angewendet (${result.action}, ${result.name}).`,
        `Memory ${result.memoryWritten ? "geschrieben" : "unverändert"} · Archiv: ${result.archivedBlocks} Einträge`,
      ].join("\n")
    }

    case "reject": {
      const id = rest[0]
      if (!id) return "Nutzung: /expert reject <proposalId>"
      const result = await rejectProposal(deps, id)
      return `Proposal ${result.proposalId} verworfen (${result.name}). Nichts wurde geschrieben.`
    }

    case "undo": {
      const name = rest[0]
      if (!name) {
        return "Nutzung: /expert undo <name> [snapshotId] — Snapshots je Experte mit /expert history einsehbar."
      }
      const result = await undo(deps, name, rest[1])
      await onChange()
      return result.restored
        ? [
            `Memory von "${result.name}" auf den Zustand vor dem letzten Schreibzug zurückgesetzt.`,
            ...(result.archiveBlocks > 0
              ? [`Archiv: ${result.archiveBlocks} ${result.archiveBlocks === 1 ? "Eintrag" : "Einträge"} zurückgerollt.`]
              : []),
            `Snapshot ${result.snapshotId} verbraucht.`,
          ].join("\n")
        : [`Snapshot ${result.snapshotId}: Memory war bereits identisch, nichts zurückgesetzt.`].join("\n")
    }

    case "history": {
      const name = rest[0]
      if (!name) return "Nutzung: /expert history <name>"
      return snapshotSummary(deps, name)
    }

    case "proposals": {
      const name = rest[0]
      const proposals = await proposalsFor(deps, name)
      if (proposals.length === 0) return "Keine offenen Vorschläge."
      const width = Math.max(...proposals.map((proposal) => proposal.id.length))
      const lines = proposals.map((proposal) => {
        const depth = proposal.depth ? ` (${proposal.depth})` : ""
        return `  ${proposal.id.padEnd(width)}  ${proposal.action}${depth} · ${proposal.name} · ${proposal.created.slice(0, 16)}\n${" ".repeat(width + 4)}${proposal.summary.slice(0, 200)}`
      })
      return [`${proposals.length} offene Vorschläge:`, ...lines, "", `Mit /expert apply <id> schreiben, /expert reject <id> verwerfen.`].join("\n")
    }

    default:
      return `Unbekannter Befehl "${sub}".\n\n${HELP}`
  }
}

export async function registerCommands(
  ctx: Context,
  options: ExpertOptions,
  onChange: () => Promise<void> = async () => {},
): Promise<void> {
  await ctx.command.transform((editor) => {
    editor.add({
      name: "expert",
      description: "Experten verwalten und lernen (list, show, new, edit, remove, remember, memorize, review, apply, reject, proposals, undo, history)",
      execute: async ({ sessionID, prompt, delivery }) => {
        let text: string
        try {
          const sessionModel = await resolveSessionModel(ctx, sessionID)
          const guard = redactedGenerate(
            (request) => ctx.experimental.generate.text(request),
            options.redactSecrets,
          )
          const deps: LifecycleDeps = {
            root: options.root,
            options,
            generate: guard.generate,
            sessionModel,
          }
          text = await executeCommand(ctx, deps, prompt.text ?? "", sessionID, onChange)
          const note = redactionNote(guard.redactions())
          if (note) text = `${text}\n${note}`
        } catch (error) {
          const message =
            error instanceof ExpertError
              ? error.message
              : `Unerwarteter Fehler: ${error instanceof Error ? error.message : String(error)}`
          text = `⚠ ${message}`
        }
        await ctx.session.synthetic({
          sessionID,
          text: [
            "Befehlsergebnis (bereits ausgeführt). Führe keine Tools aus und ändere nichts.",
            "Gib ausschließlich den Text zwischen den Markern aus, ohne die Marker selbst:",
            "",
            "<<<EXPERTS",
            text,
            "EXPERTS>>>",
          ].join("\n"),
          description: "experts",
          delivery,
        })
      },
    })
  })
}