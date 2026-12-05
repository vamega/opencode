import { Config, Redacted } from "effect"

// Every environment variable the CLI reads, in one place. Consumers yield
// these instead of touching process.env so the full surface stays visible,
// typed, and redacted where secret.

// The opencode server password: sent by clients connecting to an explicit
// --server, and adopted by a manually run or standalone server. The legacy
// name is still honored.
export const password = Config.Redacted("OPENCODE_PASSWORD").pipe(
  Config.orElse(() => Config.Redacted("OPENCODE_SERVER_PASSWORD")),
  Config.withDefault(undefined),
)

// Consume enrollment credentials before starting the server or its plugin and tool processes.
export function takeTailscaleEnrollment() {
  const key = process.env.TS_AUTHKEY || process.env.TS_AUTH_KEY
  delete process.env.TS_AUTHKEY
  delete process.env.TS_AUTH_KEY
  return {
    authKey: key ? Redacted.make(key) : undefined,
    controlURL: process.env.OPENCODE_TAILSCALE_CONTROL_URL,
  }
}

export function session() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        entry[0] !== "OPENCODE_PASSWORD" &&
        entry[0] !== "OPENCODE_SERVER_PASSWORD" &&
        entry[0] !== "TS_AUTHKEY" &&
        entry[0] !== "TS_AUTH_KEY",
    ),
  )
}

export * as Env from "./env"
