import type { Tailnet } from "@opencode/schema/tailnet"

export function describeTailnet(status: Tailnet.Status) {
  const host = `${status.hostname}:${status.port}`
  switch (status.state) {
    case "disabled":
      return `Tailscale disabled for ${host}`
    case "starting":
      return `Starting Tailscale on ${host}`
    case "needs-login":
      return `Sign in to Tailscale for ${host}\n${status.authURL}`
    case "needs-approval":
      return `Waiting for a tailnet administrator to approve ${host}`
    case "online":
      return [`Tailscale online on ${host}`, ...status.urls].join("\n")
    case "error":
      return `Tailscale error on ${host}: ${status.message}`
  }
}
