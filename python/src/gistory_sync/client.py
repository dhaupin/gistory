"""Transport-only Python client for the Gistory sync relay.

Key derivation, the ``iv.ciphertext`` payload codec, and the relay routes. It
does not merge records or verify receipts. The protocol is pinned at Gistory
``1b6a454``; the shared vectors live at ``tests/vectors`` in this repository.

``cryptography`` is an optional extra because AES-GCM is not in the stdlib.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

PBKDF2_ITERATIONS = 100_000
TAG_RAW = 0x01
TAG_DEFLATE = 0x02
MAX_DECODED_PLAINTEXT_BYTES = 64 * 1024 * 1024
PULL_LIMIT = 500
DEFAULT_RELAY = "https://gistory.creadev.org"
# Cloudflare's browser-integrity guard answers Python-urllib's default UA with 1010.
USER_AGENT = "gistory-sync-python/1.3.0 (+https://github.com/dhaupin/gistory/tree/main/python)"

_TOKEN = re.compile(r"^GS1-([A-Za-z0-9-]{8,64})\.([A-Za-z0-9_-]{43,128})$", re.IGNORECASE)


@dataclass(frozen=True)
class WatermarkStep:
    since: int
    done: bool
    failed: bool


def next_watermark(
    *,
    since: int,
    server_seq: int,
    seqs: list[int],
    failed_seqs: list[int] | tuple[int, ...] = (),
    limit: int = PULL_LIMIT,
) -> WatermarkStep:
    """Advance one pull page without moving past a head that was not received."""
    failed = set(failed_seqs)
    next_since = since
    for seq in seqs:
        if seq in failed:
            return WatermarkStep(max(since, seq - 1), False, True)
        next_since = max(next_since, seq)
    if not seqs or len(seqs) < limit:
        return WatermarkStep(max(next_since, server_seq), True, False)
    return WatermarkStep(next_since, next_since >= server_seq, False)


def default_relay() -> str:
    return (os.environ.get("GISTORY_RELAY") or DEFAULT_RELAY).rstrip("/")


class GistoryError(RuntimeError):
    """The relay, the token, or the ciphertext is unusable."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        retry_after_ms: int | None = None,
    ):
        super().__init__(message)
        self.status = status
        self.retry_after_ms = retry_after_ms

    @property
    def retryable(self) -> bool:
        """A 429 or 503 is a pause, not a permanent failure."""
        return self.status in (429, 503)


@dataclass(frozen=True)
class Pairing:
    chain_id: str
    write_secret: str


def _aesgcm():
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except ImportError as exc:  # pragma: no cover - exercised only without the extra
        raise GistoryError(
            "the Gistory client needs cryptography; install gistory-sync[crypto]"
        ) from exc
    return AESGCM


def derive_key(passphrase: str, chain_id: str) -> bytes:
    if not passphrase:
        raise GistoryError("passphrase must not be empty")
    if not chain_id:
        raise GistoryError("chain id must not be empty")
    return hashlib.pbkdf2_hmac(
        "sha256",
        passphrase.encode("utf-8"),
        chain_id.encode("utf-8"),
        PBKDF2_ITERATIONS,
        dklen=32,
    )


def _deflate(body: bytes) -> bytes:
    import zlib

    compressor = zlib.compressobj(level=9, wbits=-15)
    return compressor.compress(body) + compressor.flush()


def _inflate(body: bytes) -> bytes:
    import zlib

    decompressor = zlib.decompressobj(-15)
    out = decompressor.decompress(body, MAX_DECODED_PLAINTEXT_BYTES)
    if decompressor.unconsumed_tail:
        raise GistoryError("ciphertext inflates past the plaintext ceiling")
    out += decompressor.flush()
    if len(out) > MAX_DECODED_PLAINTEXT_BYTES:
        raise GistoryError("ciphertext inflates past the plaintext ceiling")
    return out


def _encode_body(data) -> bytes:
    body = json.dumps(
        data, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode("utf-8")
    deflated = _deflate(body)
    if len(deflated) < len(body):
        return bytes([TAG_DEFLATE]) + deflated
    return bytes([TAG_RAW]) + body


def encrypt_payload(data, key: bytes) -> str:
    iv = os.urandom(12)
    ciphertext = _aesgcm()(key).encrypt(iv, _encode_body(data), None)
    return base64.b64encode(iv).decode("ascii") + "." + base64.b64encode(
        ciphertext
    ).decode("ascii")


def decrypt_payload(payload: str, key: bytes):
    try:
        iv64, data64 = payload.split(".", 1)
        iv = base64.b64decode(iv64, validate=True)
        ciphertext = base64.b64decode(data64, validate=True)
    except (ValueError, TypeError) as exc:
        raise GistoryError("malformed ciphertext") from exc
    try:
        plaintext = _aesgcm()(key).decrypt(iv, ciphertext, None)
    except Exception as exc:  # cryptography raises InvalidTag
        raise GistoryError("ciphertext did not authenticate") from exc
    if not plaintext:
        raise GistoryError("empty plaintext")
    tag, body = plaintext[0], plaintext[1:]
    if tag == TAG_RAW:
        text = body
    elif tag == TAG_DEFLATE:
        text = _inflate(body)
    else:
        text = plaintext
    try:
        return json.loads(text.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise GistoryError("plaintext is not JSON") from exc


def new_chain_id() -> str:
    import uuid

    return str(uuid.uuid4())


def new_write_secret() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")


def pairing_token(chain_id: str, write_secret: str) -> str:
    return f"GS1-{chain_id}.{write_secret}"


def parse_pairing_token(token: str) -> Pairing:
    match = _TOKEN.match((token or "").strip())
    if not match:
        raise GistoryError("pairing token must look like GS1-<chainId>.<writeSecret>")
    return Pairing(match.group(1), match.group(2))


def device_id_for(name: str) -> str:
    return hashlib.sha256(name.encode("utf-8")).hexdigest()[:16]


class GistoryClient:
    """One device on one chain. The passphrase never leaves this object."""

    def __init__(
        self,
        *,
        relay: str = DEFAULT_RELAY,
        chain_id: str,
        write_secret: str | None = None,
        device_id: str,
        device_name: str,
        passphrase: str | None = None,
        key: bytes | None = None,
        timeout: float = 20.0,
    ):
        if key is None:
            key = derive_key(passphrase or "", chain_id)
        self.relay = (relay or DEFAULT_RELAY).rstrip("/")
        self.chain_id = chain_id
        self.write_secret = write_secret or ""
        self.device_id = device_id
        self.device_name = device_name
        self.key = key
        self.timeout = timeout

    @staticmethod
    def _retry_after_ms(headers) -> int | None:
        raw = (headers or {}).get("Retry-After")
        if not raw:
            return None
        try:
            return max(0, int(float(raw))) * 1000
        except (TypeError, ValueError):
            pass
        try:
            when = parsedate_to_datetime(raw)
            delta = (when - datetime.now(timezone.utc)).total_seconds()
            return max(0, int(delta * 1000))
        except (TypeError, ValueError, OverflowError):
            return None

    def _request(self, method: str, path: str, *, body=None, headers=None) -> dict:
        data = None if body is None else json.dumps(body).encode("utf-8")
        request_headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
        if body is not None:
            request_headers["Content-Type"] = "application/json"
        request_headers.update(headers or {})
        request = urllib.request.Request(
            f"{self.relay}{path}",
            data=data,
            headers=request_headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8") or "{}"
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:200]
            raise GistoryError(
                f"relay {method} {path} failed: {exc.code} {detail}",
                status=exc.code,
                retry_after_ms=self._retry_after_ms(exc.headers),
            ) from None
        except urllib.error.URLError as exc:
            raise GistoryError(f"relay unreachable: {exc.reason}") from None
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise GistoryError(f"relay {method} {path} returned non-JSON") from exc

    def handshake(self) -> dict:
        body = {
            "chainId": self.chain_id,
            "deviceId": self.device_id,
            "deviceName": self.device_name,
        }
        if self.write_secret:
            body["writeSecret"] = self.write_secret
        return self._request("POST", "/sync/handshake", body=body)

    def push(self, data) -> dict:
        if not self.write_secret:
            raise GistoryError("push requires the chain write secret")
        return self._request(
            "POST",
            "/sync/push",
            body={
                "chainId": self.chain_id,
                "deviceId": self.device_id,
                "data": encrypt_payload(data, self.key),
                "writeSecret": self.write_secret,
            },
        )

    def _read_device_id(self) -> str:
        # The relay excludes the caller's own rows. A stateless CLI still has
        # to see its own live claim and prior receipts, so read under a stable
        # observer identity. It never handshakes and is not in the roster.
        return "read-" + hashlib.sha256(self.device_id.encode("utf-8")).hexdigest()[:32]

    def pull(self, since: int = 0, *, include_self: bool = False) -> dict:
        """Read one chain through a safe watermark.

        A short page means there is nothing else through the head the relay
        read, so the watermark may jump to that head. A full page advances only
        to the last returned ``seq``. A decrypt failure stops before the failed
        blob and is returned in ``failures`` for a later retry.
        """
        records = []
        failures = []
        watermark = int(since or 0)
        head = watermark
        read_device = self._read_device_id() if include_self else self.device_id
        for _ in range(20):
            query = urllib.parse.urlencode(
                {
                    "chain": self.chain_id,
                    "since": watermark,
                    "deviceId": read_device,
                    "limit": PULL_LIMIT,
                }
            )
            page = self._request("GET", f"/sync/pull?{query}")
            blobs = page.get("blobs") or []
            server_seq = int(page.get("serverSeq") or watermark)
            head = max(head, server_seq)
            seqs: list[int] = []
            failed_seqs: list[int] = []
            for blob in blobs:
                seq = blob.get("seq")
                if not isinstance(seq, int):
                    raise GistoryError("relay blob is missing an integer seq")
                seqs.append(seq)
                try:
                    data = decrypt_payload(blob.get("data", ""), self.key)
                except GistoryError as exc:
                    failures.append(
                        {
                            "seq": seq,
                            "deviceId": blob.get("deviceId"),
                            "error": str(exc),
                        }
                    )
                    failed_seqs.append(seq)
                    break
                records.append(
                    {
                        "seq": seq,
                        "deviceId": blob.get("deviceId"),
                        "createdAt": blob.get("createdAt"),
                        "data": data,
                    }
                )
            step = next_watermark(
                since=watermark,
                server_seq=server_seq,
                seqs=seqs,
                failed_seqs=failed_seqs,
                limit=PULL_LIMIT,
            )
            watermark = step.since
            if step.failed or step.done:
                break
        return {
            "records": records,
            "failures": failures,
            "serverSeq": watermark,
            "head": head,
        }

    def status(self) -> dict:
        query = urllib.parse.urlencode(
            {"chain": self.chain_id, "deviceId": self.device_id}
        )
        headers = {"X-Gistry-Write-Secret": self.write_secret} if self.write_secret else None
        return self._request("GET", f"/sync/status?{query}", headers=headers)
