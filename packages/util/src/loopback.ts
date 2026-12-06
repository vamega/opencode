import { isIP } from "node:net"

export function isLoopback(hostname: string) {
  const normalized = hostname.replace(/\.$/, "")
  if (normalized === "localhost" || normalized.endsWith(".localhost") || normalized === "::1" || normalized === "[::1]")
    return true
  return isIP(normalized) === 4 && normalized.startsWith("127.")
}
