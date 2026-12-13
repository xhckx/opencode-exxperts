import { join } from "node:path"
import { Skill, type Plugin } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"

type Context = Plugin.Context

const SKILL_ID = "experts"

export const SKILL_CONTENT = [
  "# Experten",
  "",
  "Persistente Experten sind schlafende Wissensbasen: Sie haben eine Definition und ein durables Memory,",
  "werden aber nur auf Anfrage konsultiert. Sie verändern die Session nicht.",
  "",
  "## Katalog",
  "",
  "Rufe `expert_list` auf, wenn du einen Namen nicht kennst. Rate keine Namen.",
  "",
  "## Konsultieren",
  "",
  "Enthält der Prompt `expert:<name>` oder nennt der Nutzer einen Experten, dann:",
  "",
  "1. `expert_list` aufrufen, falls der Name unklar ist.",
  "2. `expert_consult` mit `{ name, question }` aufrufen. Die Frage muss den tatsächlichen",
  "   Wissensbedarf enthalten (nicht nur \"Hallo\").",
  "3. Die Antwort als Expertenmeinung einordnen und bei Bedarf mit eigener Prüfung ergänzen.",
  "",
  "`expert:<name>` ist nur ein Verweis. Führe das Tool aus, statt den Verweis zu erklären.",
  "",
  "## Gezielt nachschlagen",
  "",
  "`expert_recall` durchsucht Memory und Archiv read-only nach Stichwörtern und liefert",
  "Treffer mit Datum und Quelle. Nutze es für einzelne Fakten, Daten oder Zitate.",
  "",
  "## Grenzen",
  "",
  "- Konsultationen sind read-only. Nichts wird automatisch gespeichert.",
  "- Behaupte nie, du hättest etwas im Memory eines Experten geändert.",
  "- Wenn der Experte eine Information nicht hat, sage das und schlage vor, sie später",
  "  über den Freigabe-Workflow zu ergänzen.",
  "",
  "## Lernen (Freigabe-Gate)",
  "",
  "Lernen ist explizit und immer zweistufig: **Vorschlag → Mensch gibt frei → System schreibt**.",
  "",
  "```",
  "/expert remember @<name> [Hinweis]   Session als Waiting Conversation vorschlagen",
  "/expert memorize <name>            Waiting Conversations zu Notes verdichten",
  "/expert review <name> [wording|wording+archive]  Notes glätten",
  "/expert proposals [name]          offene Vorschläge anzeigen",
  "/expert apply <id>                   Vorschlag schreiben",
  "/expert reject <id>                  Vorschlag verwerfen",
  "```",
  "",
  "Behaupte nie, etwas sei gespeichert, bevor `/expert apply <id>` lief. Nach dem Speichern ist",
  "der Stand in `memory.md` und `archive.md` sichtbar.",
  "",
  "## Verwalten",
  "",
  "Experten werden über Befehle verwaltet, nicht über Tools:",
  "",
  "```",
  "/expert list",
  "/expert show <name>",
  "/expert new <name> [Titel]",
  "/expert edit <name>",
  "/expert remove <name>",
  "/expert help",
  "```",
].join("\n")

function skillInfo(options: ExpertOptions): Skill.Info {
  return {
    id: Skill.ID.make(SKILL_ID),
    name: Skill.Name.make(SKILL_ID),
    description: "Konsultiere persistente Experten mit durablem Memory (read-only, über expert_consult).",
    autoinvoke: false,
    path: join(options.root, "SKILL.md") as Skill.Info["path"],
    content: SKILL_CONTENT,
  }
}

export async function registerSkill(ctx: Context, options: ExpertOptions): Promise<void> {
  const info = skillInfo(options)
  await ctx.skill.transform((editor) => {
    if (editor.get(SKILL_ID)) {
      editor.update(SKILL_ID, (skill) => {
        skill.name = info.name
        skill.description = info.description
        skill.autoinvoke = info.autoinvoke
        skill.path = info.path
        skill.content = info.content
      })
    } else {
      editor.add(info)
    }
  })
  await ctx.skill.reload()
}
