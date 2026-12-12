import { Tailnet } from "@opencode/schema/tailnet"
import { Global } from "@opencode/util/global"
import { Cause, Effect, Fiber, FileSystem, Option, Redacted, Schema, Semaphore } from "effect"
import path from "node:path"
import { Env } from "../env"
import { serveTailnet, TailnetIdentityLockError, TailnetLibraryError } from "./tailscale"
import { listenTailnetControl, TailnetControlError, type Enrollment } from "./tailscale-control"

// Pass a specific URL even for the public service so tsnet cannot pick up a different TS_CONTROL_URL.
const publicControl = "https://controlplane.tailscale.com"

const Profile = Schema.Struct({
  enabled: Schema.Boolean,
  hostname: Tailnet.Hostname,
  port: Tailnet.Port,
  controlURL: Schema.String,
})

export const manageTailnet = Effect.fnUntraced(function* (input: {
  readonly registration: string
  readonly target: { host: string; port: number }
  readonly enrollment: ReturnType<typeof Env.takeTailscaleEnrollment>
  readonly policy: Effect.Effect<string | undefined>
  readonly relayPorts: Set<number>
  readonly publish: (urls: readonly string[]) => void
}) {
  const global = yield* Global.Service
  const fs = yield* FileSystem.FileSystem
  const slot = path.basename(input.registration, ".json")
  const directory = path.join(global.state, "tailscale", "managed", slot)
  const file = path.join(directory, "profile.json")
  const scope = yield* Effect.scope
  const mutex = yield* Semaphore.make(1)
  const defaultControl = input.enrollment.controlURL ?? publicControl
  let profile: typeof Profile.Type = { enabled: false, hostname: "opencode", port: 4096, controlURL: defaultControl }
  let savedProfile = false
  let status: Tailnet.Status = { hostname: profile.hostname, port: profile.port, state: "disabled" }
  let fiber: Fiber.Fiber<void> | undefined
  const update = (next: Tailnet.Status) => {
    status = next
    input.publish(next.state === "online" ? next.urls : [])
  }
  const assertAllowed = Effect.gen(function* () {
    const denied = yield* input.policy
    if (denied !== undefined) return yield* Effect.fail(new TailnetControlError(denied))
  })
  const start = Effect.fnUntraced(function* (authKey?: Redacted.Redacted<string>) {
    const settings = { hostname: profile.hostname, port: profile.port }
    update({ state: "starting", ...settings })
    const run = serveTailnet(
      { ...settings, authKey, controlURL: profile.controlURL },
      global.state,
      input.target,
      (urls) => update({ state: "online", ...settings, urls }),
      input.relayPorts,
      { directory: path.join(directory, "identity"), status: update },
    )
    fiber = yield* assertAllowed.pipe(
      Effect.andThen(run),
      Effect.scoped,
      Effect.interruptible,
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          if (Cause.hasInterruptsOnly(cause)) return
          const error = Cause.squash(cause)
          update({
            state: "error",
            ...settings,
            message:
              error instanceof TailnetControlError ||
              error instanceof TailnetLibraryError ||
              error instanceof TailnetIdentityLockError
                ? error.message
                : "Tailscale could not start or its listener stopped. Check the tailnet connection, then enable it again.",
          })
        }),
      ),
      Effect.forkIn(scope),
    )
  })
  const initialKey = input.enrollment.authKey
  input.enrollment.authKey = undefined
  const restore = fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Profile))),
    Effect.tap((saved) =>
      Effect.gen(function* () {
        profile = saved
        savedProfile = true
        if (saved.enabled) yield* start(saved.controlURL === defaultControl ? initialKey : undefined)
        else update({ state: "disabled", hostname: saved.hostname, port: saved.port })
      }),
    ),
    Effect.catchIf(
      (error) => "_tag" in error && error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.void,
    ),
    Effect.catch(() =>
      Effect.sync(() =>
        update({
          state: "error",
          hostname: profile.hostname,
          port: profile.port,
          message: "Could not read the saved Tailscale profile.",
        }),
      ),
    ),
  )

  const change = Effect.fnUntraced(function* (command: Tailnet.Command, enrollment?: Enrollment) {
    if (command.action === "status") return status
    const enabled = command.action === "enable"
    if (enabled && Option.isNone(yield* assertAllowed.pipe(Effect.interruptible, Effect.timeoutOption("5 seconds")))) {
      return yield* Effect.fail(
        new TailnetControlError("OpenCode is still starting. Try again when the service is ready."),
      )
    }
    const hostname = enabled ? (command.hostname ?? profile.hostname) : profile.hostname
    const port = enabled ? (command.port ?? profile.port) : profile.port
    const controlURL = enabled ? (enrollment?.controlURL ?? profile.controlURL) : profile.controlURL
    const parsed = URL.parse(controlURL)
    if (
      !parsed ||
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      return yield* Effect.fail(
        new TailnetControlError(
          "Use an HTTP or HTTPS coordination server URL without credentials, a query, or a fragment.",
        ),
      )
    if (savedProfile && controlURL !== profile.controlURL)
      return yield* Effect.fail(
        new TailnetControlError("The managed Tailscale identity belongs to a different coordination server."),
      )
    if (enrollment?.authKey && (enrollment.controlURL ?? publicControl) !== controlURL)
      return yield* Effect.fail(
        new TailnetControlError(
          "Set OPENCODE_TAILSCALE_CONTROL_URL when using an auth key for a custom coordination server.",
        ),
      )
    const next = { enabled, hostname, port, controlURL }
    if (
      enabled === profile.enabled &&
      hostname === profile.hostname &&
      port === profile.port &&
      controlURL === profile.controlURL &&
      status.state !== "error" &&
      !(enrollment?.authKey && status.state === "needs-login")
    )
      return status
    // Persist intent before applying it, so a crash in either transition recovers the requested state.
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.tmp`
    yield* fs.writeFileString(temp, JSON.stringify(next) + "\n", { mode: 0o600 })
    yield* fs.rename(temp, file)
    if (fiber) yield* Fiber.interrupt(fiber)
    fiber = undefined
    profile = next
    savedProfile = true
    if (enabled) yield* start(enrollment?.authKey ? Redacted.make(enrollment.authKey) : undefined)
    else update({ state: "disabled", hostname, port })
    return status
  })
  const run = Effect.runPromiseWith(yield* Effect.context<FileSystem.FileSystem | Global.Service>())
  const control = yield* listenTailnetControl(input.registration, (command, enrollment) =>
    run(change(command, enrollment).pipe(mutex.withPermits(1), Effect.uninterruptible)),
  )
  yield* restore
  return control
})
