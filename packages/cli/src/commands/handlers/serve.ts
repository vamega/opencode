import { Effect, Option } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { ServerProcess } from "../../server-process"
import { Env } from "../../env"

export default Runtime.handler(
  Commands.commands.serve,
  Effect.fnUntraced(function* (input) {
    if (input.service && input.stdio) return yield* Effect.fail(new Error("--service and --stdio cannot be combined"))
    if (input.tailscale && (input.service || input.stdio))
      return yield* Effect.fail(new Error("--tailscale requires a foreground server; omit --service and --stdio"))
    if (
      !input.tailscale &&
      (input.tailscaleEphemeral || Option.isSome(input.tailscaleHostname) || Option.isSome(input.tailscalePort))
    )
      return yield* Effect.fail(new Error("Tailscale enrollment options require --tailscale"))
    const tailscale = input.tailscale
      ? {
          hostname: Option.getOrElse(input.tailscaleHostname, () => "opencode"),
          port: Option.getOrElse(input.tailscalePort, () => 4096),
          ephemeral: input.tailscaleEphemeral,
          ...Env.takeTailscaleEnrollment(),
        }
      : undefined
    return yield* ServerProcess.run({
      mode: input.service ? "service" : input.stdio ? "stdio" : "default",
      hostname: Option.getOrUndefined(input.hostname),
      port: Option.getOrUndefined(input.port),
      cors: input.cors.length > 0 ? input.cors : undefined,
      tailscale,
    })
  }),
)
