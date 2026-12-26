// PricingPage — "/pricing", prerendered for SEO.
//
// In the AppLayout graph, so it renders in Node during prerender: static
// content only, no browser APIs at render time. The limits come from the same
// catalog the relay enforces, so the page cannot drift from the product.

import Footer from './Footer'
import SiteNav from './SiteNav'
import {
  FREE_PLAN_LIMITS,
  PLAN_OFFERS,
  PRO_PLAN_LIMITS,
  formatPlanAmount,
  type BillingPlanLimits,
  type PlanOffer,
} from '../lib/billing-plans'

const PAID_OFFERS = PLAN_OFFERS.filter(offer => offer.plan === 'pro')

function offerLabel(offer: PlanOffer): string {
  if (offer.founder) return 'Founder lifetime'
  if (offer.interval === 'month') return 'Monthly'
  if (offer.interval === 'year') return 'Yearly'
  return 'Lifetime'
}

function cadence(offer: PlanOffer): string {
  if (offer.interval === 'month') return 'per month'
  if (offer.interval === 'year') return 'per year'
  return 'one time'
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`
}

function rows(limits: BillingPlanLimits): Array<[string, string]> {
  return [
    ['Active one-time secrets', limits.secrets.activeSecrets.toLocaleString()],
    ['Creates per day', limits.secrets.createsPerDay.toLocaleString()],
    ['Each one-time secret', formatBytes(limits.secrets.totalBytes)],
    ['One-time-secret uploads per day', formatBytes(limits.secrets.bytesPerDay)],
    ['Chain attachment storage', formatBytes(limits.attachments.bytes)],
    ['Chain attachment rows', limits.attachments.rows.toLocaleString()],
  ]
}

function LimitTable({ title, limits }: { title: string; limits: BillingPlanLimits }) {
  return (
    <div className="pricing-card">
      <h2>{title}</h2>
      <ul className="pricing-limits">
        {rows(limits).map(([label, value]) => (
          <li key={label}><span>{label}</span><strong>{value}</strong></li>
        ))}
      </ul>
    </div>
  )
}

export default function PricingPage() {
  return (
    <div className="legal-page">
      <SiteNav />

      <article className="legal-body pricing-body" id="main-content" tabIndex={-1}>
        <h1>Pricing</h1>
        <p className="legal-updated">Free for the library. Pro raises the relay caps.</p>

        <p>
          Gistory is free to use: the prompt library, templates, projects, and
          encrypted sync have no paid gate. Pro is for people who use the
          one-time-secret desk and chain attachment storage heavily. The limits
          below are the same numbers the relay enforces, not a marketing table.
        </p>

        <div className="pricing-offers">
          {PAID_OFFERS.map(offer => (
            <div className={`pricing-offer${offer.founder ? ' founder' : ''}`} key={offer.id}>
              <span className="pricing-offer-label">{offerLabel(offer)}</span>
              <strong>{formatPlanAmount(offer) ?? 'At checkout'}</strong>
              <span>{cadence(offer)}</span>
              {offer.founder && <small>Limited launch, same Pro limits</small>}
            </div>
          ))}
        </div>

        <div className="pricing-grid">
          <LimitTable title="Free" limits={FREE_PLAN_LIMITS} />
          <LimitTable title="Pro" limits={PRO_PLAN_LIMITS} />
        </div>

        <p className="pricing-note">
          Pro is one plan with monthly, yearly, and one-time offers. Prices are
          in USD before tax; the configured payment gateway shows the final tax
          at checkout. The founder lifetime is a limited launch price for the
          same Pro limits.
        </p>

        <h2>How checkout works</h2>
        <p>
          Billing is provider-neutral. This deployment starts with Stripe, but the
          relay exposes the same plan, status, checkout, portal, and signed-webhook
          contract to any gateway adapter. The browser never posts card data to
          Gistory: checkout is hosted by the provider, and only a signed webhook
          changes the plan.
        </p>
        <p>
          A checkout can attach the plan to a sync chain as well as the account.
          The relay verifies that device&apos;s chain write secret before binding,
          so one subscription covers the account subject and the chain&apos;s
          attachment quota. A self-hosted relay can run in manual mode and issue
          Pro by code instead.
        </p>

        <h2>What stays free</h2>
        <p>
          Local-first storage, variable templates, tags, projects, forked prompt
          variants, search, and export are free. Encryption is not a paid feature:
          the relay never receives your passphrase or plaintext on any plan.
        </p>

        <p>
          <a href="/#/billing" className="btn btn-primary">Open billing</a>{' '}
          <a href="/security/" className="btn btn-secondary">Read the security model</a>
        </p>
      </article>

      <Footer />
    </div>
  )
}
