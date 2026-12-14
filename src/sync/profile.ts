// 🔗 packstruct `sync` profile binding (SPEC v1.2 §3)
// ====================================================
//
// The profile's entry shape is a default export carrying one function:
//
//   export default { merge(local, remote) }
//
// It reconciles two memstruct stores. The contract is owned by memstruct SPEC
// §4 (convergence, determinism, tombstone semantics, monotonicity), so this
// module links to it through ./order rather than restating it. The same total
// order backs the app's merge (`./merge.ts`) and the synced view state
// (`./view-state.ts`), so the conformance cases grade the shipped behavior,
// not a parallel implementation.

import { mergeStores, type MemstructStore } from './order'

export interface SyncProfile {
  /** Reconcile two memstruct stores into one (pure, order-independent). */
  merge(local: MemstructStore, remote: MemstructStore): MemstructStore
}

const syncProfile: SyncProfile = { merge: mergeStores }

export default syncProfile
