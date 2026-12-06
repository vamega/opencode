import { privateDirectory } from "@opencode/util/private-executable"
import path from "node:path"
import { Tailnet } from "@opencode/schema/tailnet"
import { Effect, FileSystem, Redacted, Schema } from "effect"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http"
import { Env } from "../env"
import { ServiceConfig } from "./service-config"

// Only the local service's mode-0600 registration contains this capability. The API server
// and its TCP forwarders never mount the management listener or authenticate with this key.
export const Control = Schema.Struct({ socket: Schema.NonEmptyString, token: Schema.NonEmptyString })
export type Control = typeof Control.Type
const Registration = Schema.fromJsonString(Schema.Struct({ control: Schema.optional(Control), pid: Schema.Int }))
const Enrollment = Schema.Struct({
  authKey: Schema.optional(Schema.String),
  controlURL: Schema.optional(Schema.String),
})
export type Enrollment = typeof Enrollment.Type
export class TailnetControlError extends Error {}

const Request = Schema.Struct({ command: Tailnet.Command, enrollment: Schema.optional(Enrollment) })

export const requestTailnet = Effect.fnUntraced(function* (command: Tailnet.Command, expectedPID?: number) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* ServiceConfig.registrationFile()
  const info = yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Registration)))
  if (!info.control)
    return yield* Effect.fail(
      new Error("This service does not support managed Tailscale. Restart it with this OpenCode build."),
    )
  if (expectedPID !== undefined && info.pid !== expectedPID)
    return yield* Effect.fail(new Error("The local service changed. Reconnect before managing Tailscale."))
  const { socket, token } = info.control
  const enrollment = command.action === "enable" ? Env.takeTailscaleEnrollment() : undefined
  const body = JSON.stringify({
    command,
    enrollment: enrollment && {
      authKey: enrollment.authKey && Redacted.value(enrollment.authKey),
      controlURL: enrollment.controlURL,
    },
  })
  // Use a direct connection even when the user's normal HTTP traffic goes through a proxy.
  const value = yield* Effect.tryPromise(
    (signal) =>
      new Promise<string>((resolve, reject) => {
        const req = request(
          {
            socketPath: socket,
            path: "/tailscale",
            method: "POST",
            agent: false,
            headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${token}` },
            signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          },
          async (res) => {
            try {
              const chunks: Buffer[] = []
              for await (const chunk of res) chunks.push(chunk)
              const body = Buffer.concat(chunks).toString()
              if (res.statusCode !== 200)
                return reject(new Error(body || `Tailscale control returned HTTP ${res.statusCode}`))
              resolve(body)
            } catch (error) {
              reject(error)
            }
          },
        )
        req.on("error", reject)
        req.end(body)
      }),
  )
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Tailnet.Status))(value)
})

export const listenTailnetControl = Effect.fnUntraced(function* (
  registration: string,
  handle: (command: Tailnet.Command, enrollment?: Enrollment) => Promise<Tailnet.Status>,
) {
  const token = randomBytes(32).toString("base64url")
  const expected = Buffer.from(`Bearer ${token}`)
  const name = randomBytes(12).toString("hex") + ".sock"
  const state = path.join(path.dirname(registration), "control")
  // sockaddr_un limits paths to ~100 bytes on macOS/Linux. Deep XDG roots still get an owner-only directory.
  const directory =
    Buffer.byteLength(path.join(state, name)) < 100 ? state : `/tmp/opencode-control-${process.getuid!()}`
  yield* Effect.tryPromise(() => privateDirectory(directory, "Tailscale control"))
  const socket = path.join(directory, name)
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (request, response) => {
    const actual = Buffer.from(request.headers.authorization ?? "")
    if (
      request.headers.host !== "localhost" ||
      request.headers.origin !== undefined ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      response.writeHead(403).end()
      return
    }
    if (
      request.method !== "POST" ||
      request.url !== "/tailscale" ||
      request.headers["content-type"] !== "application/json"
    ) {
      response.writeHead(404).end()
      return
    }
    void handleRequest(request, response, handle)
  })
  yield* Effect.acquireRelease(
    Effect.tryPromise(
      () =>
        new Promise<void>((resolve, reject) => {
          server.once("error", reject)
          server.listen(socket, resolve)
        }),
    ),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve())
            server.closeAllConnections()
          }),
      ),
  )
  return { socket, token } satisfies Control
})

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  handle: (command: Tailnet.Command, enrollment?: Enrollment) => Promise<Tailnet.Status>,
) {
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 16_384) {
        response.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    const { command, enrollment } = Schema.decodeUnknownSync(Schema.fromJsonString(Request))(
      Buffer.concat(chunks).toString(),
    )
    const status = await handle(command, enrollment)
    response
      .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
      .end(JSON.stringify(status))
  } catch (error) {
    // Never return the request body or validation diagnostics, which could contain an enrollment key.
    response
      .writeHead(400)
      .end(error instanceof TailnetControlError ? error.message : "Could not apply the local Tailscale request.")
  }
}
