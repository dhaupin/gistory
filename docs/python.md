---
version: '1.0'
permalink: /python
layout: default
title: The gistory-sync Python dialect
nav_order: 8
---

# The gistory-sync Python dialect

Gistory ships two dialects of the sync transport in one repository: the npm package at the root and the Python client in `python/`. Both speak the same relay contract and read the same conformance vectors in `tests/vectors`.

## What it covers

The Python dialect is transport-only:

- pairing-token parsing (`GS1-<chainId>.<writeSecret>`, case-insensitive);
- PBKDF2-SHA256 key derivation;
- the `base64(iv).base64(ciphertext)` AES-GCM payload codec, including the raw and deflate-raw tags and the 64 MiB ceiling;
- `handshake`, `push`, `pull`, and `status`.

It does not merge application data, verify receipts, or run the relay or app. Those stay in the TypeScript package and the Gistory server.

## Install and test

From a Gistory checkout:

```bash
pip install './python[crypto]'
python -m pytest -q python/tests
```

`cryptography` is optional because AES-GCM is not in the Python stdlib. The token parser, key derivation, and framing are stdlib-only. The Python distribution is not published to PyPI yet.

## Conformance

`python/tests/test_vectors.py` reads the shared `tests/vectors` files instead of keeping a private copy. A protocol change is not finished until the TypeScript and Python runners agree on tokens, crypto, payload tags, retry metadata, and the pull watermark invariant.

The [npm package](/gistory/npm) remains the browser and Node surface. The Python dialect is the terminal and service surface.
