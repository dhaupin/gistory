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

From [PyPI](https://pypi.org/project/gistory-sync/):

```bash
pip install 'gistory-sync[crypto]'
```

From a Gistory checkout while developing:

```bash
pip install './python[crypto]'
python -m pytest -q python/tests
```

`cryptography` is optional because AES-GCM is not in the Python stdlib. The token parser, key derivation, and framing are stdlib-only. The `crypto` extra is required for payload encryption. Releases are cut from the repository's `publish.yml` lane; the PyPI project is `gistory-sync`.

## Conformance

`python/tests/test_vectors.py` reads the shared `tests/vectors` files instead of keeping a private copy. A protocol change is not finished until the TypeScript and Python runners agree on tokens, crypto, payload tags, retry metadata, and the pull watermark invariant.

## Release

The PyPI project is `gistory-sync`. The repository's `publish.yml` lane builds the wheel and sdist from `python/`, gates the tag against both `package.json` and `python/pyproject.toml`, uploads through OIDC, and compares every served sha256 to the local artifacts. Before the first cut, a maintainer registers a PyPI Trusted Publisher with owner `dhaupin`, repository `gistory`, workflow `publish.yml`, and environment `pypi`; no API token is stored. See [HUMANS.md](https://github.com/dhaupin/gistory/blob/main/HUMANS.md).

The [npm package](https://www.npmjs.com/package/gistory-sync) remains the browser and Node surface. The Python dialect is the terminal and service surface, published as [gistory-sync on PyPI](https://pypi.org/project/gistory-sync/).

## Downstream

Mycelium uses the published `gistory-sync` Python package as its transport for
pinned forays, colonies, and opt-in symbiont work. Mycelium owns the receipt and
lane rules; this dialect does not verify receipts. See [the Mycelium symbiont
ecosystem](/gistory/ecosystem) for the boundary.
