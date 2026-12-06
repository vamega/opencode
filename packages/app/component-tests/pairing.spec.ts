import { expect, test } from "../../lab/playwright/test"

test("Desktop pairs through its private Tailscale listener while remote access is off", async ({ mount, page }) => {
  const component = await mount("plugins-pairing--first-pairing", { args: { response: "Tailnet disconnects after pairing" } })
  const row = component.locator('[data-action="settings-tailscale"]')
  const remote = component.getByRole("switch", { name: "Remote access", exact: true })

  await row.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(row).toContainText("opencode is connected to your tailnet.")
  await row.getByRole("button", { name: "Pair device" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("img", { name: "Pairing QR code" })).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Edit" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Refresh" }).click()
  await expect(dialog.getByRole("alert")).toHaveText("Could not update pairing details. Try again.")
  await expect(dialog.getByRole("img", { name: "Pairing QR code" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(remote).not.toBeChecked()
  await row.getByRole("button", { name: "Disconnect" }).click()
  await expect(row).toContainText("Join your tailnet as opencode.")
})

test("the connect screen can retry a failed health check after scanning a one-time QR code", async ({ mount }) => {
  const component = await mount("app-connect-to-server--retry-after-scan")
  await component.getByRole("button", { name: "Read fixture QR code" }).click()
  await expect(component.getByRole("alert")).toHaveText(
    "Could not connect. Check the server address and password, then try again.",
  )
  await expect(component.getByLabel("Pairing link", { exact: true })).toHaveValue(
    "https://build.example.test/auth/connect/example",
  )

  await component.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(component.getByRole("status")).toHaveText("Connected to https://build.example.test in this preview.")
})

test("a Keep screen active read that fails offers Try again and keeps the switch enabled", async ({ mount, page }) => {
  // The page reads three more times, 1, 2 and 4 seconds apart, before it shows the failure.
  await page.clock.install()
  const component = await mount("plugins-pairing--screen-setting-fails")
  const toggle = component.getByRole("switch", { name: "Keep screen active", exact: true })
  const error = component.getByRole("alert").filter({ hasText: "Could not update the screen activity setting." })
  const retry = component.getByRole("button", { name: "Try again", exact: true })

  await expect(toggle).toBeDisabled()
  await page.clock.runFor(8_000)
  await expect(error).toBeVisible()
  await expect(toggle).toBeEnabled()
  await expect(toggle).not.toBeChecked()

  await retry.click()
  await expect(error).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  await expect(toggle).toBeEnabled()

  await toggle.focus()
  await toggle.press("Space")
  await expect(toggle).toBeChecked()
  await expect(toggle).toBeEnabled()
})
