// Test-only declaration for the memstruct devDependency.
//
// The package ships plain ESM with no type declarations. The smoke test uses
// its reference merge as the parity oracle for src/sync/order.ts, so only the
// exported surface the test touches is declared here.
declare module 'memstruct/merge' {
  export function canonicalize(value: unknown): string
  export function contentHash(record: unknown): string
  export function clock(record: {
    createdAt?: number
    updatedAt?: number
    deletedAt?: number
  }): number
  export function isVisible(record: { updatedAt?: number; deletedAt?: number }): boolean
  export function pick<T>(a: T, b: T): T
  export function mergeStores(local: unknown, remote: unknown): unknown
}
