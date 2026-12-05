import { expect, test } from "bun:test"
import { Redacted } from "effect"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.OPENCODE_PASSWORD
  const previousLegacyPassword = process.env.OPENCODE_SERVER_PASSWORD
  const previousKey = process.env.TS_AUTHKEY
  const previousAlias = process.env.TS_AUTH_KEY
  const previousValue = process.env.OPENCODE_SESSION_ENV_TEST
  process.env.OPENCODE_PASSWORD = "password"
  process.env.OPENCODE_SERVER_PASSWORD = "legacy"
  process.env.TS_AUTHKEY = "enrollment"
  process.env.TS_AUTH_KEY = "alias"
  process.env.OPENCODE_SESSION_ENV_TEST = "included"

  const environment = Env.session()
  const enrollment = Env.takeTailscaleEnrollment()
  const consumed = [process.env.TS_AUTHKEY, process.env.TS_AUTH_KEY]

  if (previousPassword === undefined) delete process.env.OPENCODE_PASSWORD
  else process.env.OPENCODE_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
  else process.env.OPENCODE_SERVER_PASSWORD = previousLegacyPassword
  if (previousKey === undefined) delete process.env.TS_AUTHKEY
  else process.env.TS_AUTHKEY = previousKey
  if (previousAlias === undefined) delete process.env.TS_AUTH_KEY
  else process.env.TS_AUTH_KEY = previousAlias
  if (previousValue === undefined) delete process.env.OPENCODE_SESSION_ENV_TEST
  else process.env.OPENCODE_SESSION_ENV_TEST = previousValue

  expect(environment.OPENCODE_PASSWORD).toBeUndefined()
  expect(environment.OPENCODE_SERVER_PASSWORD).toBeUndefined()
  expect(environment.TS_AUTHKEY).toBeUndefined()
  expect(environment.TS_AUTH_KEY).toBeUndefined()
  expect(environment.OPENCODE_SESSION_ENV_TEST).toBe("included")
  expect(consumed[0]).toBeUndefined()
  expect(consumed[1]).toBeUndefined()
  expect(enrollment.authKey && Redacted.value(enrollment.authKey)).toBe("enrollment")
})
