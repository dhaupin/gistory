// GET /api/billing/plans — the provider-neutral plan catalog and provider DSL.

import { errorResponse, json, preflight } from '../../_shared/sync'
import { selectBillingAdapter } from '../../../adapters/billing'
import { describeBillingAdapter } from '../../../srv/billing/contract'

export const onRequestOptions = async () => preflight()

export const onRequestGet = async (context: { env: unknown }) => {
  const adapter = selectBillingAdapter(context.env)
  if (!adapter) return errorResponse('Billing adapter is not configured', 503)
  const descriptor = describeBillingAdapter(adapter, context.env)
  return json({
    mode: descriptor.mode,
    adapter: descriptor.id,
    capabilities: descriptor.capabilities,
    events: descriptor.events,
    plans: descriptor.plans,
  })
}
