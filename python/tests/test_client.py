"""Exercise the transport against a real local HTTP relay stand-in."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import pytest

pytest.importorskip("cryptography")

import gistory_sync.client as client_module
from gistory_sync import GistoryClient, GistoryError, encrypt_payload


class Relay:
    def __init__(self):
        self.blobs: list[dict] = []
        self.head = 0
        self.requests: list[dict] = []
        self.fail_status: int | None = None
        self.retry_after: str | None = None
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status: int, body: dict, headers=None):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                outer.requests.append({"method": "POST", "path": self.path})
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length) or b"{}")
                if outer.fail_status:
                    headers = {}
                    if outer.retry_after:
                        headers["Retry-After"] = outer.retry_after
                    self._send(outer.fail_status, {"error": "pause"}, headers)
                    return
                if self.path == "/sync/handshake":
                    self._send(
                        200,
                        {
                            "chainId": body.get("chainId"),
                            "serverSeq": outer.head,
                            "version": 1,
                            "writeAuth": body.get("writeSecret") == "s" * 43,
                            "devices": [
                                {"id": "device-a", "name": "laptop", "lastSeen": 1}
                            ],
                            "future": {"keep": True},
                        },
                    )
                    return
                if self.path == "/sync/push":
                    outer.head += 1
                    outer.blobs.append(
                        {
                            "seq": outer.head,
                            "deviceId": body["deviceId"],
                            "data": body["data"],
                            "createdAt": 1,
                        }
                    )
                    self._send(200, {"seq": outer.head, "serverSeq": outer.head})
                    return
                self._send(404, {})

            def do_GET(self):
                parsed = urlparse(self.path)
                query = parse_qs(parsed.query)
                outer.requests.append(
                    {"method": "GET", "path": parsed.path, "query": query}
                )
                if parsed.path == "/sync/pull":
                    since = int(query.get("since", ["0"])[0])
                    device = query.get("deviceId", [""])[0]
                    limit = int(query.get("limit", ["500"])[0])
                    if outer.fail_status:
                        headers = {}
                        if outer.retry_after:
                            headers["Retry-After"] = outer.retry_after
                        self._send(outer.fail_status, {"error": "pause"}, headers)
                        return
                    rows = [
                        blob
                        for blob in outer.blobs
                        if blob["seq"] > since and blob["deviceId"] != device
                    ][:limit]
                    self._send(200, {"blobs": rows, "serverSeq": outer.head})
                    return
                if parsed.path == "/sync/status":
                    self._send(
                        200,
                        {
                            "chainId": query.get("chain", [""])[0],
                            "serverSeq": outer.head,
                            "version": 1,
                            "devices": [],
                        },
                    )
                    return
                self._send(404, {})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def relay():
    server = Relay()
    yield server
    server.close()


def client(relay, device="device-a"):
    return GistoryClient(
        relay=relay.url,
        chain_id="chain-1234",
        write_secret="s" * 43,
        device_id=device,
        device_name=device,
        passphrase="passphrase",
    )


def test_handshake_push_and_status(relay):
    c = client(relay)
    handshake = c.handshake()
    assert handshake["writeAuth"] is True
    assert handshake["future"] == {"keep": True}
    pushed = c.push({"a": 1})
    assert pushed == {"seq": 1, "serverSeq": 1}
    status = c.status()
    assert status["serverSeq"] == 1
    status_request = relay.requests[-1]
    assert status_request["path"] == "/sync/status"
    # The secret is in the header, never the URL.
    assert "writeSecret" not in status_request["query"]


def test_full_page_advances_to_last_seq_then_short_page_to_head(relay, monkeypatch):
    monkeypatch.setattr(client_module, "PULL_LIMIT", 3)
    c = client(relay)
    for i in range(1, 6):
        c.push({"n": i})
    relay.head = 7
    page = c.pull(since=0, include_self=True)
    assert [r["seq"] for r in page["records"]] == [1, 2, 3, 4, 5]
    assert page["serverSeq"] == 7
    since_values = [
        int(r["query"]["since"][0])
        for r in relay.requests
        if r.get("path") == "/sync/pull"
    ]
    assert since_values[:2] == [0, 3]
    assert 7 not in since_values[:1]


def test_decrypt_failure_stops_before_the_blob(relay):
    c = client(relay)
    c.push({"n": 1})
    relay.blobs.append(
        {"seq": 2, "deviceId": "device-b", "data": "not-base64", "createdAt": 1}
    )
    relay.head = 3
    relay.blobs.append(
        {
            "seq": 3,
            "deviceId": "device-b",
            "data": encrypt_payload({"n": 3}, c.key),
            "createdAt": 1,
        }
    )
    page = c.pull(since=0, include_self=True)
    assert [r["seq"] for r in page["records"]] == [1]
    assert [f["seq"] for f in page["failures"]] == [2]
    assert page["serverSeq"] == 1


def test_empty_page_jumps_to_head(relay):
    c = client(relay)
    relay.head = 5
    page = c.pull(since=5)
    assert page["records"] == []
    assert page["serverSeq"] == 5


def test_include_self_uses_a_read_identity(relay):
    c = client(relay)
    c.pull(include_self=False)
    assert relay.requests[-1]["query"]["deviceId"] == ["device-a"]
    c.pull(include_self=True)
    assert relay.requests[-1]["query"]["deviceId"][0].startswith("read-")


def test_429_exposes_retry_after(relay):
    relay.fail_status = 429
    relay.retry_after = "42"
    c = client(relay)
    with pytest.raises(GistoryError) as caught:
        c.push({"a": 1})
    assert caught.value.status == 429
    assert caught.value.retry_after_ms == 42000
    assert caught.value.retryable is True


def test_503_is_retryable(relay):
    relay.fail_status = 503
    relay.retry_after = "15"
    c = client(relay)
    with pytest.raises(GistoryError) as caught:
        c.pull(since=0)
    assert caught.value.status == 503
    assert caught.value.retry_after_ms == 15000
    assert caught.value.retryable is True
