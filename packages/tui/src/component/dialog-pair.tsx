import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { Tailnet } from "@opencode/schema/tailnet"
import { renderUnicodeCompact } from "@opencode/util/qr"
import { useClient, type TailnetControl } from "../context/client"
import { isLoopback } from "@opencode/util/loopback"
import { useTuiTerminalEnvironment } from "../context/runtime"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { Link } from "../ui/link"
import { errorMessage } from "../util/error"

export function DialogPair() {
  const control = useClient().tailnet
  const dialog = useDialog()
  if (!control) return <PairLinks />
  return (
    <DialogSelect
      title="Pair a device"
      renderFilter={false}
      options={[
        { value: "existing", title: "Use existing server addresses" },
        { value: "tailscale", title: "Tailscale", description: "Connect privately through your tailnet" },
      ]}
      onSelect={(option) =>
        dialog.replace(() => (option.value === "tailscale" ? <TailnetPair control={control} /> : <PairLinks />))
      }
    />
  )
}

function TailnetPair(props: { control: TailnetControl }) {
  const client = useClient()
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const [status, setStatus] = createSignal<Tailnet.Status>()
  const [error, setError] = createSignal<string>()
  const [changing, setChanging] = createSignal(false)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  let generation = 0
  let pairWhenReady = false
  let owner: number | undefined

  async function update(command: Tailnet.Command) {
    clearTimeout(timer)
    const current = ++generation
    setError(undefined)
    setChanging(command.action !== "status")
    try {
      owner ??= (await client.api.server.info({ signal: controller.signal })).pid
      const next = await props.control(command, owner, controller.signal)
      if (controller.signal.aborted || current !== generation) return
      setStatus(next)
      if (next.state === "online" && pairWhenReady) {
        dialog.replace(() => <PairLinks urls={next.urls} owner={owner} />)
      } else if (next.state === "starting" || next.state === "needs-login" || next.state === "needs-approval") {
        timer = setTimeout(() => void update({ action: "status" }), 1000)
      }
    } catch (cause) {
      if (!controller.signal.aborted && current === generation) setError(errorMessage(cause))
    } finally {
      if (!controller.signal.aborted && current === generation) setChanging(false)
    }
  }
  onMount(() => void update({ action: "status" }))
  onCleanup(() => {
    controller.abort()
    clearTimeout(timer)
  })

  const actions = createMemo(() => {
    const state = status()?.state
    if (error()) return [{ value: "status", title: "Retry status" }]
    if (!state) return []
    if (state === "disabled") return [{ value: "enable", title: "Enable Tailscale" }]
    const primary =
      state === "online"
        ? { value: "pair", title: "Show pairing link and QR" }
        : state === "error"
          ? { value: "enable", title: "Retry enrollment" }
          : { value: "status", title: "Check status" }
    return [
      primary,
      { value: "disable", title: "Disable Tailscale", description: "Keep this machine identity for later" },
    ]
  })
  const description = () => {
    const s = status()
    if (!s) return "Loading service status…"
    switch (s.state) {
      case "disabled":
        return "Tailscale is disabled."
      case "starting":
        return "Starting Tailscale…"
      case "needs-login":
        return "Open the link to sign in to Tailscale."
      case "needs-approval":
        return "Waiting for a tailnet administrator to approve this machine."
      case "online":
        return "Connected to your tailnet."
      case "error":
        return s.message
    }
  }
  const login = () => {
    const s = status()
    return s?.state === "needs-login" ? s.authURL : undefined
  }
  return (
    <DialogSelect
      title={status() ? `Tailscale · ${status()!.hostname}:${status()!.port}` : "Tailscale"}
      renderFilter={false}
      locked={changing()}
      options={actions()}
      footer={
        <box>
          <text fg={error() ? theme.text.feedback.error.base : theme.text.muted}>{error() ?? description()}</text>
          <Show when={!error() && login()}>
            {(url) => (
              <Link href={url()} fg={theme.text.base}>
                {url()}
              </Link>
            )}
          </Show>
        </box>
      }
      onSelect={({ value }) => {
        const s = status()
        if (value === "pair" && s?.state === "online") dialog.replace(() => <PairLinks urls={s.urls} owner={owner} />)
        else if (value === "enable" || value === "disable" || value === "status") {
          if (value === "status" && error()) {
            owner = undefined
            pairWhenReady = false
          }
          if (value !== "status") pairWhenReady = value === "enable"
          void update({ action: value })
        }
      }}
    />
  )
}

function PairLinks(props: { urls?: readonly string[]; owner?: number }) {
  const host = useTuiTerminalEnvironment()
  const client = useClient()
  const dialog = useDialog()
  const dimensions = useTerminalDimensions()
  const theme = useTheme().surface("dialog")
  const [loadError, setLoadError] = createSignal<unknown>()

  dialog.setSize("large")
  dialog.setCentered(true)

  const [info] = createResource(() =>
    client.api.server
      .info()
      .then(async (info) => {
        if (props.owner !== undefined && props.owner !== info.pid)
          throw new Error("The service restarted. Reopen Pair to choose its current address.")
        const urls = props.urls ?? info.urls
        const pairing = await client.api.server.pair()
        const link = (url: string) => new URL(`/auth/connect/${pairing.code}`, url).href
        const loopback = (url: string) => isLoopback(new URL(url).hostname)
        const localURL = host.localServer && !props.urls ? urls.find(loopback) : undefined
        const local = localURL ? new URL(localURL) : undefined
        if (local) local.hostname = "localhost"
        const reachable = urls.find((url) => !loopback(url))
        return {
          links: urls.map(link),
          qr: reachable ? link(reachable) : undefined,
          localhost: local ? link(local.href) : undefined,
          minutes: Math.round(pairing.expires_in / 60),
          loopback: !reachable && !!local,
        }
      })
      .catch((error) => {
        setLoadError(error)
        return undefined
      }),
  )
  const horizontal = createMemo(() => dimensions().width >= 96)
  const content = () => {
    const value = info()
    if (!value) return
    return (
      <box flexDirection={horizontal() ? "row" : "column"} alignItems={horizontal() ? "flex-start" : "center"} gap={2}>
        <box width={horizontal() ? 29 : "100%"} flexShrink={0} gap={1}>
          <text fg={theme.text.muted} wrapMode="word">
            Open a link to connect. Links work once and expire in {value.minutes} minutes.
          </text>
          <Show when={value.localhost}>
            {(url) => (
              <box>
                <text fg={theme.text.muted}>This device</text>
                <Link href={url()} fg={theme.text.base}>
                  {url()}
                </Link>
              </box>
            )}
          </Show>
          <box>
            <text fg={theme.text.muted}>Links</text>
            <For each={value.links}>
              {(url) => (
                <Link href={url} fg={theme.text.base}>
                  {url}
                </Link>
              )}
            </For>
          </box>
          <Show when={value.loopback}>
            <text fg={theme.text.muted} wrapMode="word">
              Run `opencode service set hostname 0.0.0.0` to access the service remotely.
            </text>
          </Show>
        </box>
        <box
          width={horizontal() ? undefined : "100%"}
          flexGrow={horizontal() ? 1 : 0}
          flexShrink={0}
          alignItems={horizontal() ? "flex-end" : "center"}
        >
          <Show when={value.qr}>
            {(url) => <text fg={theme.text.base}>{renderUnicodeCompact(url(), { border: 1 })}</text>}
          </Show>
        </box>
      </box>
    )
  }

  return (
    <DialogLayout header={<DialogHeader title="Pair" />}>
      <Show
        when={loadError()}
        fallback={
          <Show when={info()} fallback={<text fg={theme.text.muted}>Loading server information…</text>}>
            <Show
              when={dimensions().height >= 36}
              fallback={
                <scrollbox
                  height={Math.max(8, dimensions().height - Math.floor(dimensions().height / 4) - 6)}
                  scrollbarOptions={{ visible: false }}
                >
                  {content()}
                </scrollbox>
              }
            >
              {content()}
            </Show>
          </Show>
        }
      >
        {(error) => (
          <box>
            <text fg={theme.text.feedback.error.base} attributes={TextAttributes.BOLD}>
              Could not load server information
            </text>
            <text fg={theme.text.muted}>{errorMessage(error())}</text>
            <text fg={theme.text.muted}>Close and reopen Pair to try again.</text>
          </box>
        )}
      </Show>
    </DialogLayout>
  )
}
