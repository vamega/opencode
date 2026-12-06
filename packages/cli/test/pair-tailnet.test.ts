import { expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { ServiceConfig } from "../src/services/service-config"
import { OPENCODE_VERSION } from "../src/version"
import { tmpdir } from "./fixture/tmpdir"
import { isolatedEnv } from "./fixture/environment"

// The owner control transport uses POSIX Unix domain sockets.
test.skipIf(process.platform === "win32")(
  "managed CLI separates enrollment from pairing and emits only the selected tailnet address",
  async () => {
    await using home = await tmpdir()
    const common = { hostname: "devbox", port: 4141 }
    const url = "http://100.64.0.2:4141"
    const approval = "https://login.example.test/authorize"
    const actions: string[] = []
    const socket = path.join(home.path, "owner.sock")
    using servers = new DisposableStack()
    servers.use(
      Bun.serve({
        unix: socket,
        async fetch(request) {
          if (request.headers.get("authorization") !== "Bearer owner-token") return new Response(null, { status: 403 })
          const { command } = await request.json()
          actions.push(command.action)
          if (command.action === "enable") {
            expect(command).toEqual({ action: "enable", ...common })
            return Response.json({ state: "needs-login", authURL: approval, ...common })
          }
          return Response.json(
            command.action === "disable"
              ? { state: "disabled", ...common }
              : { state: "online", urls: [url], ...common },
          )
        },
      }),
    )
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname === "/api/pair") {
          actions.push("pair")
          return Response.json({ code: "one-time", expires_in: 300 })
        }
        return Response.json({
          version: OPENCODE_VERSION,
          pid: process.pid,
          urls: ["http://127.0.0.1:4096", "https://other.example.test"],
          paths: { tmp: home.path },
        })
      },
    })
    const state = path.join(home.path, "state", "opencode")
    await mkdir(state, { recursive: true })
    await writeFile(
      path.join(state, ServiceConfig.filename()),
      JSON.stringify({
        url: api.url.origin,
        version: OPENCODE_VERSION,
        pid: process.pid,
        control: { socket, token: "owner-token" },
      }),
      { mode: 0o600 },
    )
    const cli = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "../src/index.ts"), ...args], {
        env: isolatedEnv(home.path, {
          TS_AUTHKEY: undefined,
          TS_AUTH_KEY: undefined,
          OPENCODE_TAILSCALE_CONTROL_URL: api.url.origin,
        }),
        stdout: "pipe",
        stderr: "pipe",
      })
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { out, err, code }
    }
    const enable = await cli(
      "service",
      "tailscale",
      "enable",
      "--hostname",
      common.hostname,
      "--port",
      "4141",
      "--json",
    )
    expect(enable.err).toBe("")
    expect(enable.code).toBe(0)
    expect(JSON.parse(enable.out)).toEqual({ state: "needs-login", authURL: approval, ...common })
    const pair = await cli("pair", "--tailscale", "--tailscale-hostname", common.hostname, "--tailscale-port", "4141")
    expect(pair.err).toContain(approval)
    expect(pair.code).toBe(0)
    expect(pair.out).toContain(url + "/auth/connect/one-time")
    expect(pair.out).not.toMatch(/127\.0\.0\.1|other\.example\.test|authorize|owner-token/)
    expect(actions).toEqual(["enable", "enable", "status", "pair"])
    const disabled = await cli("service", "tailscale", "disable", "--json")
    expect(disabled.code).toBe(0)
    expect(JSON.parse(disabled.out)).toEqual({ state: "disabled", ...common })
    for (const args of [
      ["pair", "--tailscale", "--remote"],
      ["pair", "--tailscale", "--url", url],
      ["service", "tailscale", "status", "--hostname", "different"],
    ]) {
      expect((await cli(...args)).code).toBe(1)
    }
    expect(actions).toEqual(["enable", "enable", "status", "pair", "disable"])
  },
)
