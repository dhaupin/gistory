// GET /api/health — public relay health for the /security/ page.
//
// Deliberately unauthenticated and cheap: one `SELECT 1` against D1, no user
// rows, no chain ids. It must answer even when D1 is down so the page can show
// a real degraded state instead of a generic 500. The response names only
// configuration presence (R2, Turnstile, VAPID), never their values.
//
// A fork serves its own health response from the same route; nothing here is
// tied to the hosted deployment.

import { json, preflight, type D1Database } from '../_shared/sync'

type Env = {
  GISTRY_DB?: D1Database
  GISTRY_SECRETS?: unknown
  GISTRY_TURNSTILE_SECRET?: unknown
  VAPID_PUBLIC_KEY?: unknown
  VAPID_PRIVATE_KEY?: unknown
}

type Check = { id: string; label: string; ok: boolean; detail: string }

const configured = (value: unknown): boolean => typeof value === 'string' && value.length > 0

export const onRequestOptions = async () => preflight()

export const onRequestGet = async (context: { env?: unknown }): Promise<Response> => {
  const env = (context.env || {}) as Env
  const checks: Check[] = [
    { id: 'relay', label: 'Relay route', ok: true, detail: 'Answered this request' },
  ]

  let d1Ok = false
  let d1Detail = 'GISTRY_DB binding is not configured'
  if (env.GISTRY_DB) {
    try {
      const schema = await env.GISTRY_DB.prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'chains'",
      ).first()
      d1Ok = Boolean(schema)
      d1Detail = d1Ok ? 'Query completed' : 'chains table not found'
    } catch {
      d1Detail = 'Query failed'
    }
  }
  checks.push({ id: 'd1', label: 'D1 database', ok: d1Ok, detail: d1Detail })

  return json(
    {
      ok: d1Ok,
      service: 'gistory-relay',
      checkedAt: new Date().toISOString(),
      checks,
      capabilities: {
        sync: d1Ok,
        oneTimeSecrets: d1Ok,
        objectStorage: Boolean(env.GISTRY_SECRETS),
        turnstile: configured(env.GISTRY_TURNSTILE_SECRET),
        backgroundWake:
          configured(env.VAPID_PUBLIC_KEY) && configured(env.VAPID_PRIVATE_KEY),
      },
    },
    d1Ok ? 200 : 503,
  )
}
