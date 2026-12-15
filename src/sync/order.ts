// 🧭 memstruct total order — the record-level merge contract
// ==========================================================
//
// gistory binds the packstruct `sync` profile (SPEC v1.2 §3), whose merge
// contract is owned by memstruct SPEC §4.2. The winner of two versions of one
// record is a per-id maximum over a total order:
//
//   1. The higher clock wins: max(updatedAt ?? createdAt, deletedAt ?? 0).
//   2. Equal clocks break on the lexicographically greater canonical-JSON
//      SHA-256 of the record. The hash is a function of the record alone, so
//      every replica picks the same winner without knowing which device sent
//      what — convergence holds for any number of devices and any merge order.
//
// This is the dependency-free mirror of memstruct's reference `src/merge.mjs`.
// The record shape is host-owned (see src/lib/models.ts); the envelope keys
// are memstruct's. `tests/sync-smoke.ts` pins the mirror against the installed
// memstruct package and runs its bundled conformance cases both ways.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/** Synchronous SHA-256, hex encoded. Web Crypto's digest is async; the merge is pure. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const size = ((bytes.length + 9 + 63) >> 6) << 6
  const buffer = new Uint8Array(size)
  buffer.set(bytes)
  buffer[bytes.length] = 0x80
  const view = new DataView(buffer.buffer)
  const bitLen = bytes.length * 8
  view.setUint32(size - 8, Math.floor(bitLen / 0x100000000))
  view.setUint32(size - 4, bitLen >>> 0)

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const w = new Uint32Array(64)

  for (let offset = 0; offset < size; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h[0]
    let b = h[1]
    let c = h[2]
    let d = h[3]
    let e = h[4]
    let f = h[5]
    let g = h[6]
    let hh = h[7]

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }

    h[0] = (h[0] + a) >>> 0
    h[1] = (h[1] + b) >>> 0
    h[2] = (h[2] + c) >>> 0
    h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0
    h[5] = (h[5] + f) >>> 0
    h[6] = (h[6] + g) >>> 0
    h[7] = (h[7] + hh) >>> 0
  }

  let out = ''
  for (let i = 0; i < 8; i++) out += h[i].toString(16).padStart(8, '0')
  return out
}

/** Canonical JSON: object keys sorted at every depth, no insignificant space. */
export function canonicalize(value: unknown): string {
  if (value === undefined) return 'null'
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']'
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return '{' + Object.keys(record).sort()
      .map(key => JSON.stringify(key) + ':' + canonicalize(record[key]))
      .join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

/** Stable content hash of a record, used as the final tie-break. */
export function contentHash(record: unknown): string {
  return sha256Hex(canonicalize(record))
}

/** A record's version time: the later of its last edit and its deletion. */
export function recordClock(record: {
  createdAt?: number
  updatedAt?: number | null
  deletedAt?: number | null
}): number {
  // A hand-edited backup (or a malicious chain member) can carry NaN; Math.max
  // would propagate it and make the total order depend on argument position.
  const clock = (value: number | null | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0
  return Math.max(clock(record.updatedAt ?? record.createdAt), clock(record.deletedAt))
}

/** A tombstone hides a record unless a later edit lifts it. */
export function isVisible(record: {
  updatedAt?: number | null
  deletedAt?: number | null
}): boolean {
  const deletedAt = record.deletedAt
  return deletedAt == null ||
    (typeof record.updatedAt === 'number' && record.updatedAt > deletedAt)
}

/** The winner of two versions of one record, under the total order. */
export function pickRecord<T extends {
  createdAt?: number
  updatedAt?: number | null
  deletedAt?: number | null
}>(a: T, b: T): T {
  const ca = recordClock(a)
  const cb = recordClock(b)
  if (ca !== cb) return ca > cb ? a : b
  const ha = contentHash(a)
  const hb = contentHash(b)
  if (ha === hb) return a
  return ha > hb ? a : b
}

export interface MemstructRecord {
  id: string
  createdAt: number
  updatedAt?: number | null
  deletedAt?: number | null
  [key: string]: unknown
}

export interface MemstructStore {
  memstruct: 1
  records: MemstructRecord[]
}

/**
 * Merge two memstruct stores. Records are keyed by id; each id resolves to the
 * winner of the total order. Tombstones are carried forward so deletions
 * propagate. Output records are sorted by id, so the serialization is
 * canonical and diffs cleanly against a golden.
 */
export function mergeStores(local: MemstructStore, remote: MemstructStore): MemstructStore {
  const byId = new Map<string, MemstructRecord>()
  for (const record of local.records ?? []) byId.set(record.id, record)
  for (const record of remote.records ?? []) {
    const current = byId.get(record.id)
    byId.set(record.id, current ? pickRecord(current, record) : record)
  }
  const records = [...byId.values()]
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
  return { memstruct: 1, records }
}
