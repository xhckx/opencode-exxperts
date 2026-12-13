import type { Plugin } from "@opencode/plugin"
import type { ExpertOptions } from "../options.js"

/**
 * Lern-Hinweis (SPEC §7.5): per-Session Zähler für Nachrichten seit dem letzten
 * `remember`. Überschreitet er `hintAfter`, hängt der Prompt-Hook eine kurze,
 * nicht-persistente Notiz als Instructions-Eintrag an (`experts.hint`), damit
 * die Session dem Nutzer das Speichern vorschlägt. `remember` räumt ab.
 */

export const HINT_KEY = "experts.hint"

const HINT_TEXT = [
  "Hinweis des experts-Plugins:",
  "Diese Session läuft schon, ohne Gelerntes zu speichern.",
  "Falls hier etwas Wertvolles entstanden ist, weise den Nutzer kurz darauf hin,",
  "es mit /expert remember @<name> zu speichern (Vorschlag → Freigabe → Schreiben).",
  "Beginne kein remembers ohne Aufforderung des Nutzers.",
].join(" ")

interface HintRecord {
  count: number
  shown: boolean
  since: string
}

const EMPTY: HintRecord = { count: 0, shown: false, since: "" }

export interface HintController {
  /** Nach einer Nutzer-Nachricht: Zähler hoch, Instructions-Eintrag setzen oder entfernen. */
  onPrompt(sessionID: string): Promise<void>
  /** Nach `remember`: Zähler und Eintrag zurücksetzen. */
  onClean(sessionID: string): Promise<void>
}

export function createHintController(ctx: Plugin.Context, options: ExpertOptions): HintController {
  const key = (sessionID: string) => `experts.hint.${sessionID}`

  async function read(sessionID: string): Promise<HintRecord> {
    try {
      const value = await ctx.storage.get(key(sessionID))
      if (value && typeof value === "object") {
        const raw = value as Record<string, unknown>
        const count = typeof raw.count === "number" && Number.isFinite(raw.count) ? Math.max(0, Math.round(raw.count)) : 0
        return {
          count,
          shown: raw.shown === true,
          since: typeof raw.since === "string" ? raw.since : "",
        }
      }
    } catch {
      // Storage ist ein Optimum; ein Lesefehler beginnt bei null.
    }
    return { ...EMPTY }
  }

  async function write(sessionID: string, record: HintRecord): Promise<void> {
    try {
      await ctx.storage.set(key(sessionID), record as unknown as Parameters<typeof ctx.storage.set>[1])
    } catch {
      // Zähler darf die Session nie bremsen.
    }
  }

  async function setEntry(sessionID: string, text: string | null): Promise<void> {
    try {
      if (text === null) {
        await ctx.session.instructions.entry.remove({ sessionID, key: HINT_KEY })
      } else {
        await ctx.session.instructions.entry.put({ sessionID, key: HINT_KEY, value: text })
      }
    } catch {
      // Notiz ist flüchtig; ein Fehler hier ist akzeptabel.
    }
  }

  return {
    async onPrompt(sessionID: string): Promise<void> {
      if (options.hintAfter <= 0) return
      const record = await read(sessionID)
      const count = record.count + 1
      const shown = count >= options.hintAfter
      await write(sessionID, {
        count,
        shown,
        since: record.since || new Date().toISOString(),
      })
      if (shown) {
        await setEntry(sessionID, HINT_TEXT)
      } else if (record.shown) {
        // Schwellwert wurde zurückgesetzt (z. B. optionaler Wechsel): Eintrag löschen.
        await setEntry(sessionID, null)
      }
    },

    async onClean(sessionID: string): Promise<void> {
      try {
        await ctx.storage.remove(key(sessionID))
      } catch {
        // ignorieren
      }
      await setEntry(sessionID, null)
    },
  }
}