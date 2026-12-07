import { NodeServices } from "@effect/platform-node"
import { expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { Command } from "effect/cli"
import { once } from "node:events"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { createConnection, createServer, type Server } from "node:net"
import type { Duplex } from "node:stream"
import { Commands } from "../src/commands/commands"
import serve from "../src/commands/handlers/serve"
import { forwardConnection, prepareTailnetLibraries } from "../src/services/tailscale"
import { tmpdir } from "./fixture/tmpdir"

test("embedded tailnet assets repair their cached copy and honor an external addon", async () => {
  await using dir = await tmpdir()
  const library = { path: path.join(dir.path, "source"), sha256: createHash("sha256").update("library").digest("hex") }
  await writeFile(library.path, "library")
  const assets = { addon: { path: path.join(dir.path, "unused"), sha256: "" }, library }
  const env: NodeJS.ProcessEnv = { TAILSCALE_JS_ADDON_PATH: "/system/tailscale.node" }
  await prepareTailnetLibraries(assets, dir.path, env)
  const cached = env.LIBTAILSCALE_SO_PATH!
  expect(path.basename(cached)).toBe(process.platform === "darwin" ? "libtailscale.dylib" : "libtailscale.so")
  expect(await readFile(cached, "utf8")).toBe("library")
  await writeFile(cached, "corrupt")
  delete env.LIBTAILSCALE_SO_PATH
  await prepareTailnetLibraries(assets, dir.path, env)
  expect(env).toEqual({ TAILSCALE_JS_ADDON_PATH: "/system/tailscale.node", LIBTAILSCALE_SO_PATH: cached })
  expect(await readFile(cached, "utf8")).toBe("library")
})

test.each([
  { args: ["--tailscale-hostname", "opencode"] },
  { args: ["--tailscale-port", "1234"] },
  { args: ["--tailscale-ephemeral"] },
  { args: ["--tailscale", "--service"] },
  { args: ["--tailscale", "--stdio"] },
  { args: ["--tailscale", "--tailscale-port", "0"] },
  { args: ["--tailscale", "--tailscale-port", "65536"] },
  { args: ["--tailscale", "--tailscale-hostname", "../state"] },
  { args: ["--tailscale", "--tailscale-hostname", "ends-with-"] },
])("serve rejects incompatible or invalid Tailscale arguments: $args", async ({ args }) => {
  const command = Commands.commands.serve.spec.pipe(Command.withHandler(serve))
  const exit = await Effect.runPromise(
    Command.runWith(command, { version: "test", renderErrors: false })(args).pipe(
      Effect.exit,
      Effect.provide(NodeServices.layer),
    ),
  )
  expect(Exit.isFailure(exit)).toBe(true)
})

async function listen(server: Server) {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener")
  return { host: address.address, port: address.port }
}

test("tailnet relay preserves bytes and lets the backend reply after a client half-close", async () => {
  const payload = Buffer.alloc(512 * 1024, 0xc3)
  const sockets = new Set<Duplex>()
  const backend = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = []
    socket.on("data", (chunk) => chunks.push(chunk))
    socket.on("end", () => socket.end(Buffer.concat(chunks)))
  })
  const target = await listen(backend)
  const relay = createServer({ allowHalfOpen: true }, (socket) => forwardConnection(socket, target, sockets))
  const client = createConnection(await listen(relay))
  try {
    const chunks: Buffer[] = []
    client.on("data", (chunk) => chunks.push(chunk))
    const closed = once(client, "close")
    client.end(payload)
    await closed
    expect(Buffer.concat(chunks).equals(payload)).toBe(true)
  } finally {
    client.destroy()
    for (const socket of sockets) socket.destroy()
    relay.close()
    backend.close()
  }
})
