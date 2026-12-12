export * as ServiceRegistration from "./service-registration"

import { Service } from "@opencode/client/effect/service"
import path from "node:path"
import { Duration, Effect, FileSystem, Schedule, Schema } from "effect"
import { HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import { Control } from "./tailscale-control"
import { OPENCODE_VERSION } from "../version"

const Info = Schema.Struct({ ...Service.Info.fields, control: Schema.optional(Control) })
const infoJson = Schema.fromJsonString(Info)
const encodeInfo = Schema.encodeEffect(infoJson)
const decodeInfo = Schema.decodeUnknownEffect(infoJson)

export const register = Effect.fnUntraced(function* (options: {
  readonly address: NetAddress.SocketAddress
  readonly control?: Control
  readonly password: string
  readonly id: string
  readonly file: string
  readonly shutdown: Effect.Effect<void>
  readonly checkInterval?: Duration.Input
}) {
  const fs = yield* FileSystem.FileSystem
  const temp = options.file + "." + options.id + ".tmp"
  yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
  const info = {
    id: options.id,
    control: options.control,
    version: OPENCODE_VERSION,
    url: HttpServer.formatAddress(options.address),
    pid: process.pid,
    password: options.password,
  }
  const encoded = yield* encodeInfo(info)
  const current = fs.readFileString(options.file).pipe(Effect.flatMap(decodeInfo))
  const owns = (found: typeof Info.Type) =>
    found.id === info.id &&
    found.version === info.version &&
    found.url === info.url &&
    found.pid === info.pid &&
    found.password === info.password &&
    found.control?.socket === info.control?.socket &&
    found.control?.token === info.control?.token
  yield* fs
    .writeFileString(temp, encoded, { mode: 0o600 })
    .pipe(
      // Windows rename can fail with EPERM while a contender or test polls the registration file.
      Effect.andThen(
        fs.rename(temp, options.file).pipe(Effect.retry({ times: 20, schedule: Schedule.spaced("10 millis") })),
      ),
    )
  yield* current.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("managed service registration check failed; shutting down", {
        cause,
        serviceID: options.id,
        servicePID: process.pid,
        registration: options.file,
      }).pipe(Effect.andThen(Effect.failCause(cause))),
    ),
    Effect.tap((found) =>
      owns(found)
        ? Effect.void
        : Effect.logWarning("managed service registration replaced; shutting down", {
            serviceID: options.id,
            servicePID: process.pid,
            registration: options.file,
            observedServiceID: found.id,
            observedServicePID: found.pid,
            observedVersion: found.version,
            observedURL: found.url,
          }),
    ),
    Effect.filterOrFail(owns),
    Effect.repeat(Schedule.spaced(options.checkInterval ?? "5 seconds")),
    Effect.ignore,
    Effect.andThen(options.shutdown),
    Effect.forkScoped,
  )
  return current.pipe(
    Effect.flatMap((found) => (owns(found) ? fs.remove(options.file) : Effect.void)),
    Effect.ignore,
  )
})
