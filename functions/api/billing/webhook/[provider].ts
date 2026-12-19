// POST /api/billing/webhook/<provider> — signed provider callbacks.
//
// The provider is the transport; the adapter verifies its signature and
// normalizes its events. The core applies them idempotently, so a provider
// retry is a no-op rather than a second grant.

import { errorResponse, json, preflight } from '../../../_shared/sync'
import { applyBillingEvents } from '../../../../srv/billing/store'
import { selectBillingAdapter } from '../../../../adapters/billing'
import { withBreaker } from '../../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const provider = String((context.params as { provider?: string } | undefined)?.provider || '')
  const adapter = selectBillingAdapter(context.env)
  if (!adapter || adapter.id !== provider || !adapter.verifyWebhook) {
    return errorResponse('Unknown billing webhook provider', 404)
  }

  let events
  try {
    events = await adapter.verifyWebhook(context.request, context.env)
  } catch (error) {
    return json(
      {
        error: error instanceof Error ? error.message : 'Webhook verification failed',
        code: 'billing_webhook_invalid',
      },
      400,
    )
  }

  const result = await applyBillingEvents(db, events)
  return json({ ok: true, ...result })
})
