import { expect, test } from "bun:test"
import type { Tailnet } from "@opencode/schema/tailnet"
import { canStopOnQuit } from "./tailnet"

const owner = { file: "/service.json", instance: { id: "adopted", pid: 42 }, hasControl: true }

const machine = { hostname: "desk", port: 4096 }

test("stop-on-quit preserves the adopted service while private access is configured or cannot be verified", async () => {
  const statuses: Tailnet.Status[] = [
    { ...machine, state: "online", urls: ["http://100.64.1.1:4096"] },
    { ...machine, state: "starting" },
    { ...machine, state: "needs-approval" },
    { ...machine, state: "needs-login", authURL: "https://login.example/approve" },
    { ...machine, state: "error", message: "offline" },
  ]

  for (const snapshot of statuses) expect(await canStopOnQuit(owner, async () => snapshot)).toBe(false)

  const unavailable = () => Promise.reject(new Error("control socket unavailable"))

  expect(await canStopOnQuit(owner, unavailable)).toBe(false)
  expect(await canStopOnQuit({ ...owner, hasControl: undefined }, unavailable)).toBe(false)
  expect(await canStopOnQuit({ ...owner, hasControl: false }, unavailable)).toBe(true)
  expect(await canStopOnQuit(owner, async () => ({ ...machine, state: "disabled" }))).toBe(true)
})
