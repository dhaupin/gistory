"""Run the repository's language-neutral sync vectors against the Python dialect.

The corpus lives at ``tests/vectors`` because the browser runner, the Python
runner, and the docs must read the same bytes. No test here translates a case
into bespoke assertions: every case is dispatched by its ``kind``.
"""

from __future__ import annotations

import base64
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from gistory_sync import (
    GistoryClient,
    GistoryError,
    decrypt_payload,
    derive_key,
    encrypt_payload,
    next_watermark,
    pairing_token,
    parse_pairing_token,
)

VECTORS = Path(__file__).parents[2] / "tests" / "vectors"
SCHEMA = "gistory-vector@1"
PROTOCOL = "gistory-sync@1"
SOURCE_COMMIT = "1b6a454"
REQUIRED_FAMILIES = {"token", "crypto", "payload", "relay", "unknown-fields", "watermark"}
KINDS = {
    "token-parse",
    "token-emit",
    "crypto-key",
    "crypto-aes",
    "crypto-error",
    "payload-decrypt",
    "payload-roundtrip",
    "payload-error",
    "relay",
    "relay-error",
    "watermark",
}


def load_families() -> tuple[dict[str, dict], set[str], set[str]]:
    families: dict[str, dict] = {}
    ids: set[str] = set()
    kinds: set[str] = set()
    for path in sorted(VECTORS.glob("*.json")):
        file = json.loads(path.read_text(encoding="utf-8"))
        assert file["schema"] == SCHEMA, path
        assert file["protocol"] == PROTOCOL, path
        assert file["source_commit"] == SOURCE_COMMIT, path
        assert isinstance(file["family"], str) and file["family"], path
        assert file["family"] not in families, f"duplicate family: {path}"
        assert isinstance(file["cases"], list) and file["cases"], path
        families[file["family"]] = file
        for case in file["cases"]:
            assert isinstance(case["id"], str) and case["id"], path
            assert case["id"] not in ids, f"duplicate case id: {case['id']}"
            ids.add(case["id"])
            assert case["kind"] in KINDS, f"unknown kind: {case['kind']}"
            assert isinstance(case["input"], dict), case["id"]
            assert isinstance(case["expect"], dict), case["id"]
            kinds.add(case["kind"])
    return families, ids, kinds


def cases(family: str) -> list[dict]:
    return json.loads((VECTORS / f"{family}.json").read_text(encoding="utf-8"))["cases"]


def test_envelope_and_required_families() -> None:
    families, ids, kinds = load_families()
    assert REQUIRED_FAMILIES <= families.keys()
    assert ids
    assert KINDS <= kinds


def test_token_cases() -> None:
    for case in cases("token"):
        if case["kind"] == "token-parse":
            token = case["input"]["token"]
            if case["expect"].get("error"):
                with pytest.raises(GistoryError):
                    parse_pairing_token(token)
            else:
                parsed = parse_pairing_token(token)
                assert parsed.chain_id == case["expect"]["chainId"]
                assert parsed.write_secret == case["expect"]["writeSecret"]
        elif case["kind"] == "token-emit":
            assert pairing_token(case["input"]["chainId"], case["input"]["writeSecret"]) == case["expect"]["token"]
        else:
            raise AssertionError(case["kind"])


def test_crypto_cases() -> None:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    for case in cases("crypto"):
        key = derive_key(case["input"]["passphrase"], case["input"]["chainId"])
        if case["kind"] == "crypto-key":
            assert key.hex() == case["expect"]["keyHex"]
        elif case["kind"] == "crypto-aes":
            iv = bytes.fromhex(case["input"]["ivHex"])
            plaintext = bytes.fromhex(case["input"]["plaintextHex"])
            payload = f"{base64.b64encode(iv).decode()}.{base64.b64encode(AESGCM(key).encrypt(iv, plaintext, None)).decode()}"
            assert payload == case["expect"]["payload"]
            assert AESGCM(key).decrypt(iv, base64.b64decode(case["expect"]["payload"].split(".", 1)[1]), None).hex() == case["expect"]["plaintextHex"]
        elif case["kind"] == "crypto-error":
            with pytest.raises(GistoryError):
                decrypt_payload(case["input"]["payload"], key)
        else:
            raise AssertionError(case["kind"])


def test_payload_cases() -> None:
    for case in cases("payload"):
        key = derive_key(case["input"]["passphrase"], case["input"]["chainId"])
        if case["kind"] == "payload-decrypt":
            assert decrypt_payload(case["input"]["payload"], key) == case["expect"]["data"]
        elif case["kind"] == "payload-roundtrip":
            assert decrypt_payload(encrypt_payload(case["input"]["data"], key), key) == case["expect"]["data"]
        elif case["kind"] == "payload-error":
            with pytest.raises(GistoryError):
                decrypt_payload(case["input"]["payload"], key)
        else:
            raise AssertionError(case["kind"])


def test_unknown_field_cases() -> None:
    for case in cases("unknown-fields"):
        key = derive_key(case["input"]["passphrase"], case["input"]["chainId"])
        if case["kind"] == "payload-decrypt":
            assert decrypt_payload(case["input"]["payload"], key) == case["expect"]["data"]
        elif case["kind"] == "payload-roundtrip":
            assert decrypt_payload(encrypt_payload(case["input"]["data"], key), key) == case["expect"]["data"]
        else:
            raise AssertionError(case["kind"])


def test_watermark_cases() -> None:
    for case in cases("watermark"):
        blobs = case["input"].get("blobs") or []
        step = next_watermark(
            since=case["input"]["since"],
            server_seq=case["input"]["serverSeq"],
            seqs=[blob["seq"] for blob in blobs],
            failed_seqs=case["input"].get("decrypt_failures") or (),
            limit=case["input"]["limit"],
        )
        assert {"next_since": step.since, "done": step.done, "failed": step.failed} == case["expect"]


class VectorRelay:
    """One HTTP response per case, recording what the client actually sent."""

    def __init__(self, response: dict):
        self.response = response
        self.requests: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self._reply()

            def do_POST(self) -> None:  # noqa: N802
                self._reply()

            def _reply(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b""
                outer.requests.append(
                    {
                        "method": self.command,
                        "path": self.path.split("?", 1)[0],
                        "headers": {key.lower(): value for key, value in self.headers.items()},
                        "body": json.loads(raw.decode("utf-8")) if raw else None,
                    }
                )
                body = outer.response.get("body", {})
                payload = json.dumps(body).encode("utf-8") if body != {} else b""
                self.send_response(outer.response["status"])
                headers = {"Content-Type": "application/json", **outer.response.get("headers", {})}
                for key, value in headers.items():
                    self.send_header(key, value)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                if payload:
                    self.wfile.write(payload)

            def log_message(self, format: str, *args) -> None:  # noqa: A002
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def url(self) -> str:
        host, port = self.server.server_address
        return f"http://{host}:{port}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


def subset(actual, expected) -> None:
    if isinstance(expected, dict):
        assert isinstance(actual, dict)
        for key, value in expected.items():
            subset(actual.get(key), value)
    elif isinstance(expected, list):
        assert isinstance(actual, list) and len(actual) == len(expected)
        for got, want in zip(actual, expected):
            subset(got, want)
    else:
        assert actual == expected


def assert_request(actual: dict, expected: dict) -> None:
    if "method" in expected:
        assert actual["method"] == expected["method"]
    if "path" in expected:
        assert actual["path"] == expected["path"]
    if "body" in expected:
        subset(actual["body"], expected["body"])
    for key, value in expected.get("header", {}).items():
        got = actual["headers"].get(key.lower())
        if value is None:
            assert got is None, f"{key} must not be sent"
        else:
            assert got == value


def relay_client(input_data: dict, relay: str) -> GistoryClient:
    return GistoryClient(
        relay=relay,
        chain_id=input_data["chainId"],
        passphrase=input_data["passphrase"],
        device_id="vector-device",
        device_name=input_data["deviceName"],
        write_secret=input_data.get("writeSecret"),
    )


def run_relay_case(case: dict) -> None:
    relay = VectorRelay(case["input"]["response"])
    try:
        client = relay_client(case["input"], relay.url)
        action = case["input"]["action"]
        try:
            if action == "handshake":
                result = client.handshake()
            elif action == "push":
                result = client.push(case["input"].get("data") or {})
            elif action == "pull":
                page = client.pull(since=0)
                result = {
                    "blobs": [record["data"] for record in page["records"]],
                    "serverSeq": page["serverSeq"],
                }
            elif action == "status":
                result = client.status()
            else:
                raise AssertionError(action)
        except GistoryError as error:
            assert case["kind"] == "relay-error", f"{case['id']}: unexpected error {error}"
            expected = case["expect"].get("error", {})
            if "status" in expected:
                assert error.status == expected["status"]
            if "retryAfterMs" in expected:
                assert error.retry_after_ms == expected["retryAfterMs"]
        else:
            assert case["kind"] == "relay", f"{case['id']}: expected an error"
            subset(result, case["expect"].get("result", {}))
        assert relay.requests, f"{case['id']}: no request was sent"
        assert_request(relay.requests[0], case["expect"].get("request", {}))
    finally:
        relay.close()


def test_relay_cases() -> None:
    for case in cases("relay"):
        run_relay_case(case)
