import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Schema } from "effect"
import { Tailnet } from "@opencode/schema/tailnet"
import type { Registration } from "./sidecar-credentials"

/** An explicit stop-on-quit preference applies once we know the adopted server has no active tailnet. */
export async function canStopOnQuit(owner: Registration, status: () => Promise<Tailnet.Status>) {
  if (owner.hasControl === false) return true

  if (!owner.hasControl || !owner.instance.id) return false

  return status().then(
    (snapshot) => snapshot.state === "disabled",
    () => false,
  )
}

export async function requestDesktopTailnet(
  cli: readonly string[],
  owner: Registration | undefined,
  action: Tailnet.Command["action"],
  signal: AbortSignal,
) {
  if (!owner?.hasControl || !owner.instance.id) throw new Error("The local Tailscale service is unavailable")
  const [executable, ...prefix] = cli

  if (!executable) throw new Error("The local OpenCode CLI is unavailable")

  const result = await promisify(execFile)(
    executable,
    [
      ...prefix,
      "service",
      "tailscale",
      action,
      "--json",
      "--service-file",
      owner.file,
      "--service-pid",
      String(owner.instance.pid),
      "--service-id",
      owner.instance.id,
    ],
    { signal, timeout: 20_000, windowsHide: true },
  )

  return Schema.decodeUnknownSync(Schema.fromJsonString(Tailnet.Status))(result.stdout)
}
