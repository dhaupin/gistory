// POST /api/billing/portal — open the provider's customer portal.

import { errorResponse, json, preflight } from '../../_shared/sync'
import { readEntitlement } from '../../_shared/secrets'
import { guardFlood, guardRoute, POLICIES, withBreaker } from '../../_shared/guards'
import { findBillingLink } from '../../../srv/billing/store'
import { selectBillingAdapter } from '../../../adapters/billing'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'billing-portal',
    subject: entitlement.subject,
    policy: POLICIES.billingPortal,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const adapter = selectBillingAdapter(context.env)
  if (!adapter) return errorResponse('Billing adapter is not configured', 503)
  if (!adapter.createPortal) {
    return json(
      { error: 'This deployment does not offer a customer portal.', code: 'billing_unavailable' },
      501,
    )
  }

  const link = await findBillingLink(db, { provider: adapter.id, subject: entitlement.subject })
  if (!link?.externalCustomerId) {
    return json({ error: 'No billing customer is linked to this subject.', code: 'billing_unlinked' }, 404)
  }

  const configuredOrigin = (context.env as { GISTRY_SITE_URL?: string } | undefined)?.GISTRY_SITE_URL
  const origin = (configuredOrigin || new URL(context.request.url).origin).replace(/\/$/, '')
  try {
    const portal = await adapter.createPortal(
      {
        subject: entitlement.subject,
        customerId: link.externalCustomerId,
        returnUrl: `${origin}/billing/`,
      },
      context.env,
    )
    return json({ url: portal.url })
  } catch (error) {
    return json(
      {
        error: error instanceof Error ? error.message : 'Could not open the billing portal',
        code: 'billing_portal_failed',
      },
      502,
    )
  }
})
