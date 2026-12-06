export * as Tailnet from "./tailnet.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

export const Hostname = Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/))
export const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))

export const Command = Schema.Union([
  Schema.Struct({ action: Schema.Literal("status") }),
  Schema.Struct({ action: Schema.Literal("disable") }),
  Schema.Struct({ action: Schema.Literal("enable"), hostname: optional(Hostname), port: optional(Port) }),
])
export type Command = typeof Command.Type

const settings = { hostname: Hostname, port: Port }

export const Status = Schema.Union([
  Schema.Struct({ state: Schema.Literal("disabled"), ...settings }),
  Schema.Struct({ state: Schema.Literal("starting"), ...settings }),
  Schema.Struct({ state: Schema.Literal("needs-login"), ...settings, authURL: Schema.String }),
  Schema.Struct({ state: Schema.Literal("needs-approval"), ...settings }),
  Schema.Struct({ state: Schema.Literal("online"), ...settings, urls: Schema.Array(Schema.String) }),
  Schema.Struct({ state: Schema.Literal("error"), ...settings, message: Schema.String }),
])
export type Status = typeof Status.Type
