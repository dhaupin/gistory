// Plan catalog and limits. This module is deliberately pure: the browser, the
// Pages Functions, tests, and a future Railyard adapter all read the same
// numbers from here.

export type BillingTier = 'free' | 'pro'

export interface SecretPlanLimits {
  textBytes: number
  images: number
  imageBytes: number
  totalBytes: number
  activeSecrets: number
  activeBytes: number
  createsPerDay: number
  bytesPerDay: number
}

export interface AttachmentPlanLimits {
  bytes: number
  rows: number
}

export interface BillingPlanLimits {
  secrets: SecretPlanLimits
  attachments: AttachmentPlanLimits
  wakeTargets: number
}

export interface PlanDefinition {
  id: BillingTier
  label: string
  limits: BillingPlanLimits
}

export type PlanInterval = 'month' | 'year' | 'lifetime'

export interface PlanOffer {
  id: string
  plan: BillingTier
  label: string
  interval: PlanInterval
  /** Display price in minor units; the provider price id is the charge truth. */
  amount: number | null
  currency: string | null
  priceId: string | null
  /** A launch price for the same Pro tier, not a separate entitlement. */
  founder?: boolean
}

export const FREE_PLAN_LIMITS: BillingPlanLimits = {
  secrets: {
    textBytes: 256 * 1024,
    images: 6,
    imageBytes: 4 * 1024 * 1024,
    totalBytes: 12 * 1024 * 1024,
    activeSecrets: 25,
    activeBytes: 100 * 1024 * 1024,
    createsPerDay: 25,
    bytesPerDay: 150 * 1024 * 1024,
  },
  attachments: {
    bytes: 250 * 1024 * 1024,
    rows: 2_000,
  },
  wakeTargets: 50,
}

export const PRO_PLAN_LIMITS: BillingPlanLimits = {
  secrets: {
    textBytes: 2 * 1024 * 1024,
    images: 24,
    imageBytes: 10 * 1024 * 1024,
    // The request-body ceiling is the real limit in this slice. Raise both
    // together when the upload path streams instead of buffering.
    totalBytes: 20 * 1024 * 1024,
    activeSecrets: 500,
    activeBytes: 5 * 1024 * 1024 * 1024,
    createsPerDay: 500,
    bytesPerDay: 1024 * 1024 * 1024,
  },
  attachments: {
    bytes: 2 * 1024 * 1024 * 1024,
    rows: 25_000,
  },
  wakeTargets: 200,
}

export const PLAN_DEFINITIONS: Record<BillingTier, PlanDefinition> = {
  free: { id: 'free', label: 'Free', limits: FREE_PLAN_LIMITS },
  pro: { id: 'pro', label: 'Pro', limits: PRO_PLAN_LIMITS },
}

// The list prices are display data, not the charge: Stripe's configured price
// id is authoritative. A founder lifetime is the same Pro tier at a launch
// price, so it never creates a second entitlement or a second set of limits.
export const PLAN_OFFERS: PlanOffer[] = [
  { id: 'free', plan: 'free', label: 'Free', interval: 'lifetime', amount: 0, currency: null, priceId: null },
  { id: 'pro-monthly', plan: 'pro', label: 'Pro monthly', interval: 'month', amount: 600, currency: 'USD', priceId: null },
  { id: 'pro-yearly', plan: 'pro', label: 'Pro yearly', interval: 'year', amount: 4800, currency: 'USD', priceId: null },
  { id: 'pro-lifetime', plan: 'pro', label: 'Pro lifetime', interval: 'lifetime', amount: 19900, currency: 'USD', priceId: null },
  {
    id: 'pro-founder',
    plan: 'pro',
    label: 'Pro founder lifetime',
    interval: 'lifetime',
    amount: 14900,
    currency: 'USD',
    priceId: null,
    founder: true,
  },
]

/** Format the catalog amount; null means the provider has not quoted a price. */
export function formatPlanAmount(offer: PlanOffer): string | null {
  if (offer.amount == null) return null
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: offer.currency || 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(offer.amount / 100)
}

export function limitsForTier(tier: BillingTier): SecretPlanLimits {
  return (tier === 'pro' ? PRO_PLAN_LIMITS : FREE_PLAN_LIMITS).secrets
}

export function planLimitsForTier(tier: BillingTier): BillingPlanLimits {
  return tier === 'pro' ? PRO_PLAN_LIMITS : FREE_PLAN_LIMITS
}
