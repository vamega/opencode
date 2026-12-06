import type { Tailnet } from "@opencode/schema/tailnet"

type Action = Tailnet.Command["action"] | "pair"

type State =
  | { phase: "request"; attempt: number; action: Action; previous?: Tailnet.Status }
  | { phase: "ready"; attempt: number; snapshot: Tailnet.Status; pair: boolean }
  | { phase: "failed"; attempt: number }
  | { phase: "disposed" }

type Event =
  | { type: "request"; action: Action }
  | { type: "result"; attempt: number; snapshot: Tailnet.Status }
  | { type: "failure"; attempt: number }
  | { type: "dispose" }

export function initialTailnet(): State {
  return { phase: "request", attempt: 1, action: "status" }
}

function lastSnapshot(state: State) {
  if (state.phase === "ready") return state.snapshot

  if (state.phase === "request") return state.previous
}

export function transitionTailnet(state: State, event: Event): State {
  if (state.phase === "disposed") return state

  if (event.type === "dispose") return { phase: "disposed" }

  if (event.type === "request") {
    // Disabling can supersede an enrollment poll. An in-flight change must settle first.
    if (state.phase === "request" && !(state.action === "status" && event.action === "disable" && state.previous))
      return state

    return {
      phase: "request",
      attempt: state.attempt + 1,
      action: event.action,
      previous: lastSnapshot(state),
    }
  }

  if (state.phase !== "request" || state.attempt !== event.attempt) return state

  if (event.type === "failure") return { phase: "failed", attempt: state.attempt }

  return { phase: "ready", attempt: state.attempt, snapshot: event.snapshot, pair: state.action === "pair" }
}

export function viewTailnet(state: State) {
  const snapshot = lastSnapshot(state)

  const enrolling =
    snapshot?.state === "starting" || snapshot?.state === "needs-login" || snapshot?.state === "needs-approval"

  const login = snapshot?.state === "needs-login" ? URL.parse(snapshot.authURL) : undefined

  const authURL =
    login && !login.username && !login.password && (login.protocol === "https:" || login.protocol === "http:")
      ? login.href
      : undefined

  return {
    snapshot,
    failed: state.phase === "failed",
    busy: state.phase === "request" && state.action !== "status",
    canEnable: snapshot?.state === "disabled" || snapshot?.state === "error",
    canDisable: snapshot && snapshot.state !== "disabled",
    poll: state.phase === "ready" && enrolling,
    authURL,
    pairURL: snapshot?.state === "online" ? snapshot.urls[0] : undefined,
  }
}
