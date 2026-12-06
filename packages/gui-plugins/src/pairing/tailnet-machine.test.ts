import { expect, test } from "bun:test"
import { initialTailnet, transitionTailnet, viewTailnet } from "./tailnet-machine"

const settings = { hostname: "workstation", port: 4096 }

test("disconnect during a login poll discards its late online reply and QR", () => {
  const login = transitionTailnet(initialTailnet(), {
    type: "result",
    attempt: 1,
    snapshot: { ...settings, state: "needs-login", authURL: "https://login.example/host" },
  })

  expect(viewTailnet(login)).toMatchObject({ poll: true, authURL: "https://login.example/host", pairURL: undefined })
  const polling = transitionTailnet(login, { type: "request", action: "status" })
  const disabling = transitionTailnet(polling, { type: "request", action: "disable" })
  expect(transitionTailnet(disabling, { type: "request", action: "enable" })).toBe(disabling)

  const stale = transitionTailnet(disabling, {
    type: "result",
    attempt: 2,
    snapshot: { ...settings, state: "online", urls: ["http://100.64.1.1:4096"] },
  })

  expect(stale).toBe(disabling)

  const disabled = transitionTailnet(stale, {
    type: "result",
    attempt: 3,
    snapshot: { ...settings, state: "disabled" },
  })

  expect(viewTailnet(disabled)).toMatchObject({ poll: false, canEnable: true, authURL: undefined, pairURL: undefined })
})

test("a failed IPC call can be retried; closing settings discards a late status", () => {
  const failed = transitionTailnet(initialTailnet(), { type: "failure", attempt: 1 })

  expect(viewTailnet(failed).failed).toBe(true)
  const retry = transitionTailnet(failed, { type: "request", action: "status" })
  const disposed = transitionTailnet(retry, { type: "dispose" })
  expect(
    transitionTailnet(disposed, { type: "result", attempt: 2, snapshot: { ...settings, state: "disabled" } }),
  ).toBe(disposed)
})
