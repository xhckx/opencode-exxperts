import { Plugin } from "@opencode/plugin"
import { mkdir } from "node:fs/promises"
import { readOptions } from "./options.js"
import { registerCommands } from "./integration/commands.js"
import { registerPromptHook } from "./integration/prompt-hook.js"
import { registerSkill } from "./integration/skill.js"
import { registerTools } from "./integration/tools.js"
import { createRpcHandlers } from "./integration/rpc.js"
import { Experts } from "./rpc.js"

/** The parts of the RPC registration this plugin uses; the host returns more. */
interface Registration {
  events: {
    emit: (
      ...args:
        | ["changed", Record<string, unknown>]
        | ["proposals", Record<string, unknown>]
    ) => Promise<void>
  }
  dispose: () => Promise<void>
}

export default Plugin.define({
  id: "experts",
  async setup(ctx) {
    const options = readOptions(ctx.options)
    await mkdir(options.root, { recursive: true, mode: 0o700 })

    await registerSkill(ctx, options)
    await registerCommands(ctx, options, () => ctx.skill.reload())
    await registerTools(ctx, options)
    await registerPromptHook(ctx, options)

    // SPEC §8: the server half of the shared RPC contract. Events flow back to
    // the GUI through the registration's emitter.
    let registration: Registration | undefined
    const handlers = createRpcHandlers(ctx, options, async (name, data) => {
      await registration?.events.emit(name, data)
    })
    registration = (await ctx.rpc.register(Experts, handlers)) as unknown as Registration

    return async () => {
      await registration?.dispose()
    }
  },
})