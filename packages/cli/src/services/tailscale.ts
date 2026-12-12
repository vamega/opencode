import { Flock } from "@opencode/util/flock"
import type { Tailnet } from "@opencode/schema/tailnet"
import { Global } from "@opencode/util/global"
import { install } from "@opencode/util/private-executable"
import { Effect, FileSystem, Redacted, Schedule } from "effect"
import { readFile } from "node:fs/promises"
import { createConnection } from "node:net"
import path from "node:path"
import type { Duplex } from "node:stream"
import bundled, { type TailnetAssets } from "./tailscale-assets"

export interface TailnetOptions {
  readonly hostname: string
  readonly port: number
  readonly ephemeral?: boolean
  readonly authKey?: Redacted.Redacted<string>
  readonly controlURL?: string
}

export class TailnetLibraryError extends Error {
  constructor(cause: unknown) {
    super(
      "OpenCode could not initialize its Tailscale libraries. Install the matching tailscale-js addon and libtailscale for this build, then enable Tailscale again.",
      { cause },
    )
  }
}

export class TailnetIdentityLockError extends Error {
  constructor(directory: string) {
    super(
      `Could not confirm exclusive access to the managed Tailscale identity in ${directory}. Check for another service using this directory before retrying.`,
    )
  }
}

type Target = { readonly host: string; readonly port: number }

export const serveTailnet = Effect.fnUntraced(function* (
  options: TailnetOptions,
  state: string,
  target: Target,
  onListen: (urls: string[]) => void,
  relayPorts: Set<number>,
  managed?: { readonly directory: string; readonly status: (status: Tailnet.Status) => void },
) {
  const nativeError = (cause: unknown) => (managed ? new TailnetLibraryError(cause) : cause)
  const assets = bundled
  if (assets) {
    const global = yield* Global.Service
    yield* Effect.tryPromise({
      try: () => prepareTailnetLibraries(assets, global.bin, process.env),
      catch: nativeError,
    })
  }
  const { TailscaleNode } = yield* Effect.tryPromise({ try: () => import("tailscale-js"), catch: nativeError })
  const fs = yield* FileSystem.FileSystem
  const dir = options.ephemeral
    ? yield* fs.makeTempDirectoryScoped({ prefix: "opencode-tailscale-" })
    : (managed?.directory ?? path.join(state, "tailscale", options.hostname))
  if (!options.ephemeral) {
    yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 })
    yield* fs.chmod(dir, 0o700)
    // Running two servers with the same persisted identity would put one machine key on the wire twice.
    const acquire = Effect.acquireRelease(
      Effect.tryPromise({
        try: () => Flock.acquire(dir, { dir, timeoutMs: 0, recovery: managed ? "dead-local-process" : undefined }),
        catch: (error) => error,
      }),
      (lock) => Effect.promise(() => lock.release()),
    )
    // Wait outside acquireRelease so disabling the service can interrupt a contested handoff.
    yield* managed
      ? acquire.pipe(
          Effect.retry({
            while: (error) => error instanceof Flock.TimeoutError,
            times: 20,
            schedule: Schedule.spaced("250 millis"),
          }),
          Effect.mapError((error) => (error instanceof Flock.TimeoutError ? new TailnetIdentityLockError(dir) : error)),
        )
      : acquire
  }
  const node = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        new TailscaleNode({
          hostname: options.hostname,
          dir,
          ephemeral: options.ephemeral,
          authKey: options.authKey === undefined ? undefined : Redacted.value(options.authKey),
          controlURL: options.controlURL,
        }),
      catch: nativeError,
    }),
    (node) => Effect.promise(() => node.close()),
  )
  const settings = { hostname: options.hostname, port: options.port }
  let listening = false
  if (managed) {
    const observe = Effect.gen(function* () {
      const status = yield* Effect.tryPromise(() => node.status())
      if (status.BackendState === "NeedsMachineAuth") managed.status({ state: "needs-approval", ...settings })
      else if (status.BackendState === "NeedsLogin" && status.AuthURL && loginURL(status.AuthURL))
        managed.status({ state: "needs-login", authURL: status.AuthURL, ...settings })
      else if (status.BackendState === "Running" && listening && status.TailscaleIPs?.length)
        managed.status({ state: "online", urls: addresses(status.TailscaleIPs, options.port), ...settings })
      else managed.status({ state: "starting", ...settings })
    })
    yield* Effect.forkScoped(
      observe.pipe(
        Effect.catch(() => Effect.sync(() => managed.status({ state: "starting", ...settings }))),
        Effect.andThen(Effect.suspend(() => Effect.sleep(listening ? "5 seconds" : "500 millis"))),
        Effect.forever,
      ),
    )
  }
  // Register the node finalizer before waiting for login. SIGINT can then cancel a pending enrollment.
  yield* Effect.tryPromise(() => node.up())
  const listener = yield* Effect.acquireRelease(
    Effect.tryPromise(() => node.listen(`:${options.port}`)),
    (listener) => Effect.sync(() => listener.close()),
  )
  const ips = yield* Effect.tryPromise(() => node.ips())
  if (!ips.length) return yield* Effect.fail(new Error("The Tailscale node has no assigned IP address"))
  const sockets = new Set<Duplex>()
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const socket of sockets) socket.destroy()
    }),
  )
  listening = true
  onListen(addresses(ips, options.port))
  return yield* Effect.tryPromise(async (signal) => {
    while (!signal.aborted) {
      const connection = await listener.accept()
      if (signal.aborted) connection.destroy()
      else forwardConnection(connection, target, sockets, relayPorts)
    }
  })
})

function addresses(ips: readonly string[], port: number) {
  return ips.map((ip) => `http://${ip.includes(":") ? `[${ip}]` : ip}:${port}`)
}

function loginURL(value: string) {
  const url = URL.parse(value)
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
}

export async function prepareTailnetLibraries(assets: TailnetAssets, bin: string, env: NodeJS.ProcessEnv) {
  const unpack = (asset: TailnetAssets["addon"], name: string) =>
    install({
      root: path.join(bin, "tailscale"),
      name,
      version: "native",
      sha256: asset.sha256,
      read: () => readFile(asset.path),
      replaceInvalid: true,
    })
  env.TAILSCALE_JS_ADDON_PATH ??= await unpack(assets.addon, "tailscale.node")
  if (!env.LIBTAILSCALE_SO_PATH && !env.LIBTAILSCALE_PATH)
    env.LIBTAILSCALE_SO_PATH = await unpack(assets.library, process.platform === "darwin" ? "libtailscale.dylib" : "libtailscale.so")
}

// Relay bytes untouched so HTTP upgrades, streaming responses and Basic authentication all use the regular server.
export function forwardConnection(peer: Duplex, target: Target, sockets: Set<Duplex>, relayPorts?: Set<number>) {
  const local = createConnection({ ...target, allowHalfOpen: true })
  const abort = () => {
    peer.destroy()
    local.destroy()
  }
  for (const socket of [peer, local]) {
    sockets.add(socket)
    socket.once("error", abort)
    socket.once("close", () => {
      sockets.delete(socket)
      if (!socket.readableEnded || !socket.writableFinished) abort()
    })
  }
  // Identify relayed requests by their actual socket before forwarding any bytes.
  local.once("connect", () => {
    const port = local.localPort
    if (port !== undefined && relayPorts) {
      relayPorts.add(port)
      local.once("close", () => relayPorts.delete(port))
    }
    peer.pipe(local).pipe(peer)
  })
}
