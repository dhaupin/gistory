// Server-side entry point for the shared plan catalog. The constants live in
// `src/lib/billing-plans.ts` so the npm library can emit declarations without
// reaching outside its root; this re-export keeps server imports stable.
export * from '../../src/lib/billing-plans'
