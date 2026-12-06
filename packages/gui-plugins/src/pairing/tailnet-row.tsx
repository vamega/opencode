import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { createKeyed, usePlugin, type IpcClient } from "@opencode/plugin/gui"
import type { Pairing } from "./contract"
import type definition from "./index"
import { initialTailnet, transitionTailnet, viewTailnet } from "./tailnet-machine"

export function TailnetRow(props: { client: IpcClient<typeof Pairing.spec>; onPair: (address: string) => void }) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [state, setState] = createSignal(initialTailnet())
  const view = createMemo(() => viewTailnet(state()))

  const dispatch = (event: Parameters<typeof transitionTailnet>[1]) =>
    setState((previous) => transitionTailnet(previous, event))

  createKeyed(state, (current) => {
    if (current.phase === "request") {
      const controller = new AbortController()

      onCleanup(() => controller.abort())
      const signal = AbortSignal.any([ctx.signal, controller.signal, AbortSignal.timeout(25_000)])

      void props.client.tailnet(current.action === "pair" ? "status" : current.action, { signal }).then(
        (snapshot) => dispatch({ type: "result", attempt: current.attempt, snapshot }),
        () => dispatch({ type: "failure", attempt: current.attempt }),
      )

      return
    }

    // Re-read the private listener when issuing a code: another client may have disconnected or renamed the node.
    const currentView = viewTailnet(current)

    if (current.phase === "ready" && current.pair && currentView.pairURL) props.onPair(currentView.pairURL)

    if (!currentView.poll) return
    const timer = setTimeout(() => dispatch({ type: "request", action: "status" }), 3_000)

    onCleanup(() => clearTimeout(timer))
  })
  onCleanup(() => dispatch({ type: "dispose" }))

  const description = createMemo(() => {
    const snapshot = view().snapshot

    if (view().failed) return ctx.t("tailnet.unavailable")

    if (!snapshot) return ctx.t("common.loading")

    if (snapshot.state === "error")
      return ctx.t("tailnet.error", { hostname: snapshot.hostname, message: snapshot.message })

    return ctx.t(`tailnet.${snapshot.state}`, { hostname: snapshot.hostname })
  })

  return (
    <ui.SettingsRow id="settings-tailscale" title={ctx.t("tailnet.title")} description={description()}>
      <div class="flex flex-wrap items-center gap-2">
        <Show when={view().failed}>
          <ui.Button onClick={() => dispatch({ type: "request", action: "status" })}>{ctx.t("retry")}</ui.Button>
        </Show>
        <Show when={view().authURL}>
          {(url) => <ui.Button disabled={view().busy} onClick={() => ctx.system.openExternal(url())}>{ctx.t("tailnet.login")}</ui.Button>}
        </Show>
        <Show when={view().pairURL}>
          <ui.Button disabled={view().busy} onClick={() => dispatch({ type: "request", action: "pair" })}>
            {ctx.t("pair.open")}
          </ui.Button>
        </Show>
        <Show when={view().canEnable}>
          <ui.Button disabled={view().busy} onClick={() => dispatch({ type: "request", action: "enable" })}>
            {ctx.t("tailnet.enable")}
          </ui.Button>
        </Show>
        <Show when={view().canDisable}>
          <ui.Button
            variant="ghost"
            disabled={view().busy}
            onClick={() => dispatch({ type: "request", action: "disable" })}
          >
            {ctx.t("tailnet.disable")}
          </ui.Button>
        </Show>
      </div>
    </ui.SettingsRow>
  )
}
