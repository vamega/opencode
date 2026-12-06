import { expect, test } from "bun:test"
import { Effect } from "effect"
import { chmod, mkdir, stat, writeFile } from "node:fs/promises"
import { request } from "node:http"
import path from "node:path"
import { listenTailnetControl } from "../src/services/tailscale-control"
import { isolatedEnv } from "./fixture/environment"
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

test.skipIf(process.platform === "win32")(
  "native commands use exactly the adopted service registration and generation",
  async () => {
    await using home = await tmpdir()
    const file = path.join(home.path, "adopted.json")
    const id = crypto.randomUUID()
    const calls: string[] = []
    const env = isolatedEnv(home.path)
    await mkdir(env.OPENCODE_CONFIG_DIR, { recursive: true })
    await writeFile(path.join(env.OPENCODE_CONFIG_DIR, "service-local.json"), '{"disabled":true}')
    const cli = async (action: string, ...flags: string[]) => {
      const command = Bun.spawn(
        [
          process.execPath,
          path.join(import.meta.dir, "../src/index.ts"),
          "service",
          "tailscale",
          action,
          "--json",
          ...flags,
        ],
        { env, stdout: "pipe", stderr: "pipe" },
      )
      const [code, output, error] = await Promise.all([
        command.exited,
        new Response(command.stdout).text(),
        new Response(command.stderr).text(),
      ])
      return { code, output, error }
    }
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const control = yield* listenTailnetControl(file, async (command) => {
            calls.push(command.action)
            return { state: "disabled", hostname: "adopted", port: 4096 }
          })
          yield* Effect.promise(async () => {
            await writeFile(file, JSON.stringify({ id, pid: process.pid, control }), { mode: 0o600 })
            const args = ["--service-file", file, "--service-pid", String(process.pid), "--service-id"]
            const success = await cli("status", ...args, id)
            expect(success.code).toBe(0)
            expect(JSON.parse(success.output).hostname).toBe("adopted")
            expect((await cli("enable", ...args, crypto.randomUUID())).code).not.toBe(0)
            expect(
              (
                await cli(
                  "disable",
                  "--service-file",
                  file,
                  "--service-pid",
                  String(process.pid + 1),
                  "--service-id",
                  id,
                )
              ).code,
            ).not.toBe(0)
            expect((await cli("disable", "--service-file", file)).code).not.toBe(0)
            await chmod(file, 0o644)
            expect((await cli("enable", ...args, id)).code).not.toBe(0)
            expect(calls).toEqual(["status"])
            expect(await Bun.file(path.join(home.path, "state", "opencode", "service-local.json")).exists()).toBe(false)
          })
        }),
      ),
    )
  },
  30_000,
)
