import { expect, test } from "bun:test"
import { Effect } from "effect"
import { stat } from "node:fs/promises"
import { request } from "node:http"
import path from "node:path"
import { listenTailnetControl } from "../src/services/tailscale-control"
import { tmpdir } from "./fixture/tmpdir"

test.skipIf(process.platform === "win32")(
  "only the elected service's local owner credential can manage Tailscale",
  async () => {
    await using home = await tmpdir()
    const calls: string[] = []
    const registration = path.join(home.path, "service.json")
    const socket = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const control = yield* listenTailnetControl(registration, async (command) => {
            calls.push(command.action)
            return { state: "disabled", hostname: "opencode", port: 4096 }
          })
          const send = (authorization: string, origin?: string) =>
            new Promise<number | undefined>((resolve, reject) => {
              const req = request(
                {
                  socketPath: control.socket,
                  path: "/tailscale",
                  method: "POST",
                  headers: {
                    host: "localhost",
                    authorization,
                    "content-type": "application/json",
                    ...(origin && { origin }),
                  },
                },
                (response) => {
                  response.resume()
                  resolve(response.statusCode)
                },
              )
              req.on("error", reject)
              req.end(JSON.stringify({ command: { action: "status" } }))
            })
          yield* Effect.promise(async () => {
            expect((await stat(path.dirname(control.socket))).mode & 0o777).toBe(0o700)
            expect(await send("Basic " + Buffer.from("opencode:server-password").toString("base64"))).toBe(403)
            expect(await send("Bearer a-paired-session-token")).toBe(403)
            expect(await send("Bearer " + control.token, "https://example.test")).toBe(403)
            expect(await send("Bearer " + control.token)).toBe(200)
            expect(calls).toEqual(["status"])
          })
          return control.socket
        }),
      ),
    )
    expect(await Bun.file(socket).exists()).toBe(false)
  },
)
