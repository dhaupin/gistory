// POST /api/billing/checkout — start a provider-hosted checkout.
//
// The client never sees a provider secret and never posts card data here. The
// adapter returns a hosted URL; the provider's webhook is the only thing that
// changes the subject's plan.

import {
  constantTimeEqualHex,
  errorResponse,
  hashWriteSecret,
  isValidChainId,
  isValidWriteSecret,
  json,
  preflight,
  readJson,
} from '../../_shared/sync'
import { readEntitlement } from '../../_shared/secrets'
import { guardFlood, guardRoute, inspectBody, POLICIES, withBreaker } from '../../_shared/guards'
import { BillingGateError } from '../../../srv/billing/gates'
import { createBillingGateway } from '../../../srv/billing/service'
import { selectBillingAdapter } from '../../../adapters/billing'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'billing-checkout',
    subject: entitlement.subject,
    policy: POLICIES.billingCheckout,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const body = await readJson(context.request, 32_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const planId = typeof body.planId === 'string' ? body.planId.trim() : ''
  const chainId = typeof body.chainId === 'string' ? body.chainId.trim() : ''
  if (chainId) {
    if (!isValidChainId(chainId)) return errorResponse('Invalid chain id', 400)
    if (!isValidWriteSecret(body.writeSecret)) {
      return errorResponse('A chain write secret is required to attach a plan to a chain', 400)
    }
    const chain = await db
      .prepare('SELECT push_hash FROM chains WHERE id = ?')
      .bind(chainId)
      .first<{ push_hash?: string }>()
    if (
      !chain?.push_hash ||
      !constantTimeEqualHex(await hashWriteSecret(body.writeSecret), chain.push_hash)
    ) {
      return errorResponse('Wrong write secret for that chain', 403)
    }
  }

  const adapter = selectBillingAdapter(context.env)
  if (!adapter) return errorResponse('Billing adapter is not configured', 503)
  const gateway = createBillingGateway({ db, adapter, env: context.env })

  const configuredOrigin = (context.env as { GISTRY_SITE_URL?: string } | undefined)?.GISTRY_SITE_URL
  const origin = (configuredOrigin || new URL(context.request.url).origin).replace(/\/$/, '')
  try {
    const checkout = await gateway.checkout({
      subject: entitlement.subject,
      planId,
      chainId: chainId || undefined,
      successUrl: `${origin}/#/billing?checkout=success`,
      cancelUrl: `${origin}/#/billing?checkout=cancelled`,
    })
    return json({ url: checkout.url })
  } catch (error) {
    if (error instanceof BillingGateError) {
      return json({ error: error.message, code: error.code }, error.status)
    }
    return json(
      {
        error: error instanceof Error ? error.message : 'Could not start checkout',
        code: 'billing_checkout_failed',
      },
      502,
    )
  }
})
