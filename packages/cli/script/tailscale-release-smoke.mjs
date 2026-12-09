// Run against a relocated release and an isolated coordinator from the binding's test suite.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { setTimeout as sleep } from "node:timers/promises"
import { TailscaleNode } from "tailscale-js"
import pkg from "../package.json" with { type: "json" }

const [binary, controlFixture] = process.argv.slice(2)
const version = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim().replace(/^opencode v/, "")
assert.ok(version.startsWith(`${pkg.version}-tailscale.`), `expected an upstream-based fork version, got ${version}`)
const { startControl } = await import(pathToFileURL(path.resolve(controlFixture)))
const home = await mkdtemp(path.join(tmpdir(), "opencode-release-"))
const key = "tskey-auth-local-fixture"
try {
  const control = await startControl({ authKey: key })
  try {
    const peer = new TailscaleNode({ hostname: "release-peer", dir: path.join(home, "peer"), controlURL: control.url, authKey: key, logFD: -1 })
    try {
      await peer.up()
      // The packaged child has neither build paths nor a system libtailscale override.
      const cli = spawn(binary, ["serve", "--tailscale", "--port", "0"], {
        cwd: home, stdio: ["ignore", "pipe", "pipe"],
        env: {
          HOME: home, PATH: "/usr/bin:/bin", XDG_CONFIG_HOME: path.join(home, "config"),
          XDG_CACHE_HOME: path.join(home, "cache"), XDG_STATE_HOME: path.join(home, "state"),
          XDG_DATA_HOME: path.join(home, "data"), OPENCODE_DISABLE_AUTOUPDATE: "1",
          OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_PASSWORD: "local-fixture",
          OPENCODE_TAILSCALE_CONTROL_URL: control.url, TS_AUTHKEY: key, TS_NO_LOGS_NO_SUPPORT: "true",
        },
      })
      let output = ""
      for (const stream of [cli.stdout, cli.stderr]) stream.setEncoding("utf8").on("data", text => { output += text })
      const exited = once(cli, "close")
      try {
        const deadline = Date.now() + 60_000
        let url
        while (Date.now() < deadline && cli.exitCode === null && cli.signalCode === null) {
          url = /tailscale listening on (http:\/\/[0-9.]+:\d+)/.exec(output)?.[1]
          if (url) break
          await sleep(100)
        }
        assert.ok(url, `release failed to listen on the test tailnet\n${output}`)
        const socket = await peer.dial(new URL(url).host)
        try {
          const req = request(new URL("/api/info", url), {
            auth: "opencode:local-fixture", createConnection: () => socket, signal: AbortSignal.timeout(10_000),
          })
          const response = once(req, "response")
          req.end()
          const [res] = await response
          assert.equal(res.statusCode, 200)
          const info = JSON.parse(Buffer.concat(await res.toArray()).toString())
          assert.equal(info.pid, cli.pid)
          assert.equal(info.version, version)
        } finally {
          socket.destroy()
        }
      } finally {
        cli.kill("SIGTERM")
        const timer = setTimeout(() => cli.kill("SIGKILL"), 10_000)
        try { await exited } finally { clearTimeout(timer) }
      }
    } finally { await peer.close() }
  } finally { await control.close() }
} finally { await rm(home, { recursive: true, force: true }) }
