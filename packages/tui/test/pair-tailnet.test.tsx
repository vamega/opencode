import type { Tailnet } from "@opencode/schema/tailnet"
import { renderUnicodeCompact } from "@opencode/util/qr"
import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { createAppFixture } from "./fixture/app"
import { json } from "./fixture/tui-client"

const loopback = "http://127.0.0.1:4096"
const address = "http://100.64.0.2:4096"
const code = "device123"
const link = `${address}/auth/connect/${code}`
const qr = renderUnicodeCompact(link, { border: 1 })
  .split("\n")
  .find((row) => row.trim().length > 3)!
  .trim()
const config = { animations: false, keybinds: { "server.pair": "f6" } }
const info = { version: "test", pid: 1234, urls: [loopback, address], paths: { tmp: "/tmp" } }

test("Pair signs into Tailscale before issuing an OpenCode code for the selected private endpoint", async () => {
  const host = { hostname: "workstation", port: 4096 }
  let status: Tailnet.Status = { ...host, state: "disabled" }
  let pairs = 0
  let instance = info.pid
  const actions: string[] = []
  await using setup = await createAppFixture({
    config,
    width: 150,
    height: 52,
    service: {
      reconnect: async () => {
        throw new Error("unexpected reconnect")
      },
      restart: async () => {
        throw new Error("unexpected restart")
      },
      tailnet: async (command, pid) => {
        expect(pid).toBe(info.pid)
        actions.push(command.action)
        if (command.action === "enable")
          status = { ...host, state: "needs-login", authURL: "https://login.example.com/tailscale" }
        if (command.action === "disable") status = { ...host, state: "disabled" }
        return status
      },
    },
    fetch(url) {
      if (url.pathname === "/api/info") return json({ ...info, pid: instance })
      if (url.pathname === "/api/pair") {
        pairs++
        return json({ code, expires_in: 300 })
      }
    },
  })
  await setup.ready
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
  setup.mockInput.pressKey("F6")
  await setup.waitForFrame((frame) => frame.includes("Use existing server addresses"))
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Enable Tailscale") && frame.includes("workstation"))
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("https://login.example.com/tailscale"))
  expect(pairs).toBe(0)
  status = { ...host, state: "online", urls: [address] }
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("100.64.0.2") && frame.includes(qr))
  expect(pairs).toBe(1)
  expect(actions.slice(0, 2)).toEqual(["status", "enable"])
  expect(actions).not.toContain("disable")

  // A new server can replace the managed service while the dialog is open.
  setup.mockInput.pressEscape()
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
  setup.mockInput.pressKey("F6")
  await setup.waitForFrame((frame) => frame.includes("Use existing server addresses"))
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Show pairing link and QR"))
  instance++
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("The service restarted"))
  expect(pairs).toBe(1)
})

test("an attached TUI pairs at an advertised reachable address without local management", async () => {
  await using setup = await createAppFixture({
    config,
    width: 150,
    height: 52,
    fetch(url) {
      if (url.pathname === "/api/info") return json(info)
      if (url.pathname === "/api/pair") return json({ code, expires_in: 300 })
    },
  })
  await setup.ready
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
  setup.mockInput.pressKey("F6")
  await setup.waitForFrame(
    (frame) => frame.includes("100.64.0.2") && frame.includes(qr) && !frame.includes("Enable Tailscale"),
  )
})

test("a local operator can disable pending Tailscale approval and keep the Pair dialog usable", async () => {
  const host = { hostname: "devbox", port: 4141 }
  let disabled = false
  await using setup = await createAppFixture({
    config,
    service: {
      reconnect: async () => {
        throw new Error("unexpected reconnect")
      },
      restart: async () => {
        throw new Error("unexpected restart")
      },
      tailnet: async (command) => {
        if (command.action === "disable") disabled = true
        return { ...host, state: disabled ? "disabled" : "needs-approval" }
      },
    },
  })
  await setup.ready
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
  setup.mockInput.pressKey("F6")
  await setup.waitForFrame((frame) => frame.includes("Use existing server addresses"))
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Waiting for a tailnet administrator"))
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Enable Tailscale") && frame.includes("devbox"))
  expect(disabled).toBe(true)
})
