import { closeSync, writeSync } from "node:fs"

// Service.ensure passes fd 3 only to a command that understands this startup protocol.
// Consume the marker before the service starts any tools or plugins.
let active =
  process.env.OPENCODE_SERVICE_REPORT_FD === "3" && process.argv.includes("serve") && process.argv.includes("--service")
delete process.env.OPENCODE_SERVICE_REPORT_FD

/** Close the startup pipe once the service has started or failed. */
export function finishStartupReport(cause?: () => string) {
  if (!active) return false
  active = false
  try {
    if (cause) writeSync(3, Buffer.from(cause() + "\n").subarray(-8192))
  } catch {
    // A client that abandoned startup no longer has a reader.
  } finally {
    closeSync(3)
  }
  return true
}
