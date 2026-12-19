// Provider-neutral billing client. The relay routes are the gateway surface;
// this module is DOM-free so a browser, a CLI, or another product's front end
// can call the same contract.

import { SYNC_BASE } from '../sync/identity'
import type { BillingPlanLimits, BillingTier, PlanOffer } from './billing-plans'

export type BillingCapability = 'manual' | 'checkout' | 'portal' | 'webhook'
export type BillingEventType =
  | 'subscription.active'
  | 'subscription.updated'
  | 'subscription.canceled'
  | 'payment.failed'
  | 'license.granted'

export interface BillingPlansResponse {
  mode: 'manual' | 'stripe' | 'none'
  adapter: string
  capabilities: BillingCapability[]
  events: BillingEventType[]
  plans: PlanOffer[]
}

export interface BillingStatusResponse {
  subject: string
  tier: BillingTier
  plan: BillingTier
  grantedPlan: BillingTier | null
  source: 'default' | 'manual' | 'stripe' | 'license'
  status: 'active' | 'past_due' | 'canceled'
  currentPeriodEnd: number | null
  limits: BillingPlanLimits
  billing: {
    mode: 'manual' | 'stripe' | 'none'
    adapter: string
    capabilities: BillingCapability[]
    events: BillingEventType[]
    linked: boolean
  }
}

export class BillingError extends Error {
  code: string
  status: number
  body?: { error?: unknown; code?: unknown } | null

  constructor(code: string, message: string, status = 0) {
    super(message)
    this.name = 'BillingError'
    this.code = code
    this.status = status
  }
}

const API_TIMEOUT_MS = 20_000

function apiBase(): string {
  return `${SYNC_BASE.replace(/\/+$/, '')}/api/billing`
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS)
  try {
    const response = await fetch(`${apiBase()}${path}`, { ...init, signal: controller.signal })
    if (!response.ok) {
      let body: { error?: unknown; code?: unknown } | null = null
      try {
        body = (await response.json()) as { error?: unknown; code?: unknown }
      } catch {
        /* a provider error may not be JSON */
      }
      const message = typeof body?.error === 'string' ? body.error : `Billing request failed (${response.status})`
      const code = typeof body?.code === 'string' ? body.code : 'billing_request_failed'
      const error = new BillingError(code, message, response.status)
      error.body = body
      throw error
    }
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof BillingError) throw error
    if (error instanceof Error && error.name === 'AbortError') {
      throw new BillingError('timeout', 'The billing relay did not respond. Try again.')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

export function fetchBillingPlans(): Promise<BillingPlansResponse> {
  return api('/plans')
}

export function fetchBillingStatus(token: string): Promise<BillingStatusResponse> {
  return api('/status', { headers: authHeaders(token) })
}

export function startBillingCheckout(
  token: string,
  input: { planId: string; chainId?: string; writeSecret?: string },
): Promise<{ url: string }> {
  return api('/checkout', {
    method: 'POST',
    headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function openBillingPortal(token: string): Promise<{ url: string }> {
  return api('/portal', {
    method: 'POST',
    headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
    body: '{}',
  })
}
