// Stripe transport. This module speaks Stripe's HTTP API and verifies its
// webhook signature; it does not know about Gistory plans or subjects. The
// adapter above it owns that mapping.

import type { NormalizedBillingEvent } from '../../srv/billing/types'

export interface StripeEnv {
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  STRIPE_API_BASE?: string
  STRIPE_PRICE_PRO_MONTHLY?: string
  STRIPE_PRICE_PRO_YEARLY?: string
  STRIPE_PRICE_PRO_LIFETIME?: string
  STRIPE_PRICE_PRO_FOUNDER?: string
}

const STRIPE_API = 'https://api.stripe.com'
const WEBHOOK_TOLERANCE_SECONDS = 300
const STRIPE_TIMEOUT_MS = 15_000

function envString(env: unknown, key: keyof StripeEnv): string {
  const value = (env as StripeEnv | undefined)?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

async function stripeRequest(
  env: unknown,
  path: string,
  form: URLSearchParams,
  options: { idempotencyKey?: string } = {},
): Promise<Record<string, unknown>> {
  const secret = envString(env, 'STRIPE_SECRET_KEY')
  if (!secret) throw new Error('Stripe is not configured')
  const base = envString(env, 'STRIPE_API_BASE') || STRIPE_API
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), STRIPE_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
      },
      body: form,
      signal: controller.signal,
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Stripe request timed out', { cause: error })
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
  const text = await response.text()
  let data: Record<string, unknown> = {}
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    /* a non-JSON provider error is still reported by status below */
  }
  if (!response.ok) {
    const error = data.error as { message?: string } | undefined
    throw new Error(error?.message || `Stripe request failed (${response.status})`)
  }
  return data
}

export async function createStripeCheckout(
  env: unknown,
  input: {
    priceId: string
    subject: string
    chainId?: string
    successUrl: string
    cancelUrl: string
    mode: 'subscription' | 'payment'
    idempotencyKey?: string
  },
): Promise<{ url: string }> {
  const form = new URLSearchParams()
  form.set('mode', input.mode)
  form.set('line_items[0][price]', input.priceId)
  form.set('line_items[0][quantity]', '1')
  form.set('success_url', input.successUrl)
  form.set('cancel_url', input.cancelUrl)
  form.set('client_reference_id', input.subject)
  form.set('metadata[subject]', input.subject)
  if (input.chainId) form.set('metadata[chain]', input.chainId)
  if (input.mode === 'subscription') {
    form.set('subscription_data[metadata][subject]', input.subject)
    if (input.chainId) form.set('subscription_data[metadata][chain]', input.chainId)
  }
  form.set('allow_promotion_codes', 'true')
  form.set('billing_address_collection', 'auto')
  const session = await stripeRequest(env, '/v1/checkout/sessions', form, {
    idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
  })
  const url = typeof session.url === 'string' ? session.url : ''
  if (!url) throw new Error('Stripe did not return a checkout URL')
  return { url }
}

export async function createStripePortal(
  env: unknown,
  input: { customerId: string; returnUrl: string; idempotencyKey?: string },
): Promise<{ url: string }> {
  if (!input.customerId) throw new Error('No Stripe customer is linked')
  const form = new URLSearchParams()
  form.set('customer', input.customerId)
  form.set('return_url', input.returnUrl)
  const session = await stripeRequest(env, '/v1/billing_portal/sessions', form, {
    idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
  })
  const url = typeof session.url === 'string' ? session.url : ''
  if (!url) throw new Error('Stripe did not return a portal URL')
  return { url }
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return Array.from(new Uint8Array(signature))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function verifyStripeSignature(
  rawBody: string,
  header: string,
  secret: string,
  now = Date.now(),
): Promise<boolean> {
  if (!secret || !header) return false
  let timestamp = 0
  const signatures: string[] = []
  for (const part of header.split(',')) {
    const [key, value] = part.trim().split('=', 2)
    if (key === 't') timestamp = Number(value)
    if (key === 'v1' && value) signatures.push(value)
  }
  if (!Number.isFinite(timestamp) || timestamp <= 0 || signatures.length === 0) return false
  if (Math.abs(Math.floor(now / 1000) - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return false
  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`)
  return signatures.some(signature => constantTimeEqualHex(signature, expected))
}

interface StripeObject {
  id?: string
  object?: string
  status?: string
  mode?: string
  payment_status?: string
  customer?: string
  subscription?: string
  client_reference_id?: string
  current_period_end?: number
  cancel_at?: number
  metadata?: Record<string, string>
  items?: { data?: Array<{ price?: { id?: string } }> }
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function idValue(value: unknown): string | null {
  if (typeof value === 'string') return value || null
  const id = (value as { id?: unknown } | undefined)?.id
  return typeof id === 'string' && id ? id : null
}

function subjectOf(object: StripeObject): string | undefined {
  return object.metadata?.subject || object.client_reference_id || undefined
}

function chainOf(object: StripeObject): string | undefined {
  return object.metadata?.chain || undefined
}

function externalIds(object: StripeObject): {
  externalCustomerId: string | null
  externalSubscriptionId: string | null
} {
  return {
    externalCustomerId: idValue(object.customer),
    externalSubscriptionId:
      idValue(object.subscription) ||
      (object.object === 'subscription' ? stringValue(object.id) : null),
  }
}

function eventTime(value: unknown): number {
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now()
}

function normalizedStatus(value: unknown): 'active' | 'past_due' | 'canceled' {
  if (value === 'past_due' || value === 'unpaid') return 'past_due'
  if (value === 'canceled' || value === 'incomplete_expired') return 'canceled'
  return 'active'
}

function periodEnd(object: StripeObject): number | null {
  const seconds = Number(object.current_period_end ?? object.cancel_at)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null
}

export function normalizeStripeEvent(event: Record<string, unknown>): NormalizedBillingEvent[] {
  const type = String(event.type || '')
  const id = String(event.id || '')
  if (!id || !type) return []
  const object = ((event.data as { object?: StripeObject } | undefined)?.object ?? {}) as StripeObject
  const provider = 'stripe'
  const createdAt = eventTime(event.created)
  const ids = externalIds(object)
  const subject = subjectOf(object)
  const chainId = chainOf(object)

  if (type === 'checkout.session.completed') {
    if (object.payment_status && object.payment_status !== 'paid' && object.payment_status !== 'no_payment_required') {
      return []
    }
    if (object.mode === 'payment') {
      return [{ type: 'license.granted', provider, eventId: id, subject, chainId, plan: 'pro', createdAt, ...ids }]
    }
    return [
      {
        type: 'subscription.active',
        provider,
        eventId: id,
        subject,
        chainId,
        plan: 'pro',
        status: 'active',
        currentPeriodEnd: null,
        createdAt,
        ...ids,
      },
    ]
  }

  if (type === 'customer.subscription.created' || type === 'customer.subscription.updated') {
    const status = normalizedStatus(object.status)
    return [
      {
        type: status === 'canceled' ? 'subscription.canceled' : 'subscription.updated',
        provider,
        eventId: id,
        subject,
        chainId,
        plan: 'pro',
        status,
        currentPeriodEnd: periodEnd(object),
        createdAt,
        ...ids,
      },
    ]
  }

  if (type === 'customer.subscription.deleted') {
    return [
      {
        type: 'subscription.canceled',
        provider,
        eventId: id,
        subject,
        chainId,
        plan: 'pro',
        status: 'canceled',
        currentPeriodEnd: periodEnd(object),
        createdAt,
        ...ids,
      },
    ]
  }

  if (type === 'invoice.payment_failed') {
    return [
      {
        type: 'payment.failed',
        provider,
        eventId: id,
        subject,
        chainId,
        createdAt,
        ...ids,
      },
    ]
  }

  return []
}

export async function verifyAndNormalizeStripeWebhook(
  request: Request,
  env: unknown,
): Promise<NormalizedBillingEvent[]> {
  const secret = envString(env, 'STRIPE_WEBHOOK_SECRET')
  const raw = await request.text()
  const header = request.headers.get('stripe-signature') || ''
  if (!(await verifyStripeSignature(raw, header, secret))) {
    throw new Error('Invalid Stripe webhook signature')
  }
  const event = JSON.parse(raw) as Record<string, unknown>
  return normalizeStripeEvent(event)
}
