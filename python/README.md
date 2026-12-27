# gistory-sync (Python dialect)

Transport-only Python client for the Gistory sync relay. It derives the
passphrase key, encrypts and decrypts `iv.ciphertext` payloads, and calls
`handshake`, `push`, `pull`, and `status`. It does not merge application data or
verify receipts.

This dialect lives beside the npm package in the Gistory repository, not in a
separate service. The protocol is pinned at Gistory `1b6a454`; the browser,
TypeScript, and Python implementations read the same shared vectors in
[`tests/vectors`](../tests/vectors).

**Website:** [gistory.creadev.org](https://gistory.creadev.org) · **Docs:** [docs.creadev.org/gistory](https://docs.creadev.org/gistory) · **npm:** [gistory-sync](https://www.npmjs.com/package/gistory-sync) · **PyPI:** [gistory-sync](https://pypi.org/project/gistory-sync/) · **Creadev.org:** [creadev.org](https://creadev.org)

## Install

From PyPI:

```sh
pip install 'gistory-sync[crypto]'
```

From a Gistory checkout while developing:

```sh
pip install './python[crypto]'
```

`cryptography` is optional because AES-GCM is not in the Python stdlib. The
token parser, PBKDF2 key derivation, and payload framing are stdlib-only. The
`crypto` extra is required for `encrypt_payload` and `decrypt_payload`;
`derive_key` is stdlib-only. Releases are cut by the repository's `publish.yml` lane; the
PyPI project is `gistory-sync` and the trusted publisher is registered against
this repository's `publish.yml`.

## Use

```python
from gistory_sync import GistoryClient, parse_pairing_token

pairing = parse_pairing_token("GS1-chain-1234.<write secret>")
client = GistoryClient(
    relay="https://gistory.creadev.org",
    chain_id=pairing.chain_id,
    write_secret=pairing.write_secret,
    device_id="my-device",
    device_name="laptop",
    passphrase="the shared passphrase",
)
client.handshake()
client.push({"hello": "world"})
page = client.pull(since=0)
client.status()
```

The passphrase never leaves the process; only the chain id, device id, and
ciphertext reach the relay. The write secret authorizes writes and is sent to
`status` in `X-Gistry-Write-Secret`.

`pull()` returns:

```python
{
    "records": [{"seq": 1, "deviceId": "...", "createdAt": ..., "data": {...}}],
    "failures": [{"seq": 2, "deviceId": "...", "error": "..."}],
    "serverSeq": 2,   # safe next watermark
    "head": 5,        # last head the relay reported
}
```

A short page allows the watermark to jump to the head. A full page advances only
to the last returned `seq`. A decrypt failure stops before the failed blob so a
later pull retries it. The relay still excludes the caller's own rows by
default; pass `include_self=True` only when a caller needs a stable read identity
for its own past writes.

`GistoryError` exposes `status`, `retry_after_ms`, and `retryable` (429/503).
The transport does not sleep or retry by itself; the caller owns that policy.

## Protocol choices

- PBKDF2-SHA256, 100000 iterations, 32-byte key.
- AES-GCM with a 12-byte IV; payload is `base64(iv).base64(ciphertext)`.
- Plaintext tags: `0x01` raw UTF-8 JSON, `0x02` deflate-raw JSON; an untagged
  plaintext is legacy JSON.
- `MAX_DECODED_PLAINTEXT_BYTES` is 64 MiB.
- Token grammar is case-insensitive: `GS1-<chainId>.<writeSecret>` with chain id
  8..64 characters and secret 43..128 characters.

## Consumers

Mycelium's `mycelium/gistory.py` is a fork of this transport. It should depend on `gistory-sync[crypto]` (pin the same release line) and keep only its own merge, foraging, and colony policy; do not copy the transport again. The same rule applies to any other service that needs the relay contract: import `gistory_sync`, not a local `gistory.py`.

## Test

```sh
pip install -e './python[test]'
python -m pytest -q python/tests
```

The vector runner does not use Cloudflare, D1, a live relay, a clock, or a random
IV. It reads the repository's shared `tests/vectors` files.
