// POST /api/billing/webhook/<provider> — signed provider callbacks.
//
// The provider is the transport; the adapter verifies its signature and
// normalizes its events. The core applies them idempotently, so a provider
// retry is a no-op rather than a second grant.

import { errorResponse, json, preflight } from '../../../_shared/sync'
import { BillingGateError } from '../../../../srv/billing/gates'
import { createBillingGateway } from '../../../../srv/billing/service'
import { selectBillingAdapter } from '../../../../adapters/billing'
import { withBreaker } from '../../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const provider = String((context.params as { provider?: string } | undefined)?.provider || '')
  const adapter = selectBillingAdapter(context.env)
  if (!adapter || adapter.id !== provider) {
    return errorResponse('Unknown billing webhook provider', 404)
  }

  const gateway = createBillingGateway({ db, adapter, env: context.env })
  let events
  try {
    events = await gateway.verifyWebhook(context.request)
  } catch (error) {
    if (error instanceof BillingGateError) {
      return json({ error: error.message, code: error.code }, error.status)
    }
    return json(
      {
        error: error instanceof Error ? error.message : 'Webhook verification failed',
        code: 'billing_webhook_invalid',
      },
      400,
    )
  }

  const result = await gateway.apply(events)
  return json({ ok: true, ...result })
})
