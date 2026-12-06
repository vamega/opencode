import { Service } from "@opencode/client/effect/service"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServiceConfig } from "../../../services/service-config"
import { requestTailnet } from "../../../services/tailscale-control"
import { describeTailnet } from "../../tailnet"

export default Runtime.handler(
  Commands.commands.service.commands.tailscale,
  Effect.fn("cli.service.tailscale")(function* (input) {
    if (input.action !== "enable" && (Option.isSome(input.hostname) || Option.isSome(input.port)))
      return yield* Effect.fail(new Error("--hostname and --port require enable"))
    const file = Option.getOrUndefined(input.serviceFile)
    const pid = Option.getOrUndefined(input.servicePid)
    const id = Option.getOrUndefined(input.serviceId)
    const owner = file !== undefined && pid !== undefined && id !== undefined ? { file, pid, id } : undefined
    if (!owner) {
      if (file !== undefined || pid !== undefined || id !== undefined)
        return yield* Effect.fail(new Error("--service-file, --service-pid and --service-id must be used together."))
      if ((yield* ServiceConfig.read()).disabled)
        return yield* Effect.fail(
          new Error(
            "Tailscale management requires the background service; run `opencode service unset disabled` first",
          ),
        )
      yield* Service.ensure(yield* ServiceConfig.options())
    }
    const status = yield* requestTailnet(
      input.action === "enable"
        ? { action: "enable", hostname: Option.getOrUndefined(input.hostname), port: Option.getOrUndefined(input.port) }
        : { action: input.action },
      owner,
    )
    process.stdout.write((input.json ? JSON.stringify(status) : describeTailnet(status)) + "\n")
  }),
)
