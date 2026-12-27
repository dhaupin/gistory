---
version: '1.0'
permalink: /ecosystem
layout: default
title: The Mycelium symbiont ecosystem
nav_order: 9
---

# The Mycelium symbiont ecosystem

Gistory is the transport. Mycelium is the forager and the database. The two
meet through the `gistory-sync` package and the relay contract, not through a
second copy of the wire protocol.

## The members

- **Gistory** owns the relay routes, pairing tokens, PBKDF2 key derivation, the
  `iv.ciphertext` AES-GCM framing, and the shared conformance vectors. The npm
  package and the Python dialect in this repository speak the same contract.
- **Mycelium** depends on `gistory-sync>=1.3.0` for transport. Its
  `mycelium forage` commands run pinned, data-only forays, verify receipts, and
  merge a colony. Mycelium owns the receipt and lane rules; Gistory does not.
- **mycelium-sync** is the self-hosted relay for Mycelium colonies. It stays a
  blind transport: encrypted snapshots and sequence numbers, no plaintext, no
  compute scheduler.
- **Symbiont mode** is the opt-in Mycelium client that spends a bounded sliver
  of idle cycles on a pinned public foray. It uses a separate compute chain and
  a separate device identity so it never holds the user's primary write secret.

## The invariants

1. The relay stores ciphertext and metadata only; it never receives a
   passphrase, derived key, signing seed, or plaintext receipt.
2. A foray is data only. The client never runs code from a relay or from a
   submitted payload.
3. A receipt is bound to its unit, spec, foray, corpus, and pins. A rehashed
   receipt whose metadata or metrics do not reproduce is not a result.
4. Gistory does not verify receipts and does not schedule work. Verification
   and scheduling are Mycelium-side rules.
5. A symbiont is opt-in, bounded, and stoppable. It is not telemetry and it
   does not read the user's collection.
6. Official pools are Mycelium-side work selections, not chains. A local pool
   run needs no relay and no membership; a colony is still a Gistory chain.

## Packages and pins

- npm: [`gistory-sync`](https://www.npmjs.com/package/gistory-sync)
- Python: [`gistory-sync`](https://pypi.org/project/gistory-sync/) (1.3.0 at the
  time of this note)
- protocol vectors: [`tests/vectors`](https://github.com/dhaupin/gistory/tree/main/tests/vectors), pinned at `1b6a454`

Read the transport contract in the [Python dialect](/gistory/python) and the
colony contract in the [Mycelium forage
docs](https://docs.creadev.org/mycelium/forage). The symbiont's consent and
resource contract is in [Mycelium symbiont
mode](https://docs.creadev.org/mycelium/symbiont).

This page records the integration boundary. It does not add a Gistory compute
service, a receipt store, or a Rust dialect.
