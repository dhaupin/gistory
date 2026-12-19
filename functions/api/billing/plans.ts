// GET /api/billing/plans — the provider-neutral plan catalog.

import { errorResponse, json, preflight } from '../../_shared/sync'
import { selectBillingAdapter } from '../../../adapters/billing'

export const onRequestOptions = async () => preflight()

export const onRequestGet = async (context: { env: unknown }) => {
  const adapter = selectBillingAdapter(context.env)
  if (!adapter) return errorResponse('Billing adapter is not configured', 503)
  return json({
    mode: adapter.mode,
    adapter: adapter.id,
    plans: adapter.plans(context.env),
  })
}
