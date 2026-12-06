import type { Tailnet } from "@opencode/schema/tailnet"

/** Both the first code and its replacements must belong to the listener the operator selected. */
export async function issueTailnetCode<T>(address: string, status: () => Promise<Tailnet.Status>, issue: () => Promise<T>) {
  const snapshot = await status()

  if (snapshot.state !== "online" || !snapshot.urls.includes(address))
    throw new Error("The selected Tailscale listener is unavailable")

  return issue()
}
