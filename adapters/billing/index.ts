import type { BillingAdapter } from '../../srv/billing/types'
import { manualBillingAdapter } from './manual'
import { noBillingAdapter } from './none'
import { stripeBillingAdapter } from './stripe'

export function selectBillingAdapter(env: unknown): BillingAdapter | null {
  const id = (env as { GISTRY_BILLING?: string } | undefined)?.GISTRY_BILLING || 'manual'
  if (id === 'none') return noBillingAdapter
  if (id === 'manual') return manualBillingAdapter
  if (id === 'stripe') return stripeBillingAdapter
  return null
}

export { manualBillingAdapter, noBillingAdapter, stripeBillingAdapter }
