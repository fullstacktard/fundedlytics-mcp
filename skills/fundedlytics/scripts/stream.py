#!/usr/bin/env python3
"""Stream the Fundedlytics live feed (wss://fundedlytics.com/ws) with reconnect + resume.

Dependency-free (stdlib only, Python 3.8+): a minimal RFC 6455 client.
Prints one JSON FeedEvent per line (NDJSON) on stdout; status on stderr.

python3 stream.py [--channels payouts,big_payouts,rule_changes,firm_status] [--firms tradeify,phidias]
                  [--min-amount 1000] [--state .fundedlytics-cursor] [--max-events N]
Env: FUNDEDLYTICS_WS_URL (default wss://fundedlytics.com/ws), FUNDEDLYTICS_API_KEY (Fundedlytics Pro API key, required)
"""
import base64
import hashlib
import json
import os
import select
import socket
import ssl
import struct
import sys
import time
import urllib.parse

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class Closed(Exception):
    pass


class WS:
    def __init__(self, url, headers=None, timeout=15):
        u = urllib.parse.urlsplit(url)
        secure = u.scheme == "wss"
        port = u.port or (443 if secure else 80)
        raw = socket.create_connection((u.hostname, port), timeout=timeout)
        self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=u.hostname) if secure else raw
        self.buf = b""
        key = base64.b64encode(os.urandom(16)).decode()
        path = (u.path or "/") + (f"?{u.query}" if u.query else "")
        lines = [f"GET {path} HTTP/1.1", f"Host: {u.netloc}", "Upgrade: websocket", "Connection: Upgrade",
                 f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13", "User-Agent: fundedlytics-skill/0.1"]
        lines += [f"{k}: {v}" for k, v in (headers or {}).items()]
        self.sock.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise Closed("handshake: connection closed")
            self.buf += chunk
        head, self.buf = self.buf.split(b"\r\n\r\n", 1)
        status = head.split(b"\r\n")[0].decode()
        if " 101 " not in status + " ":
            raise Closed(f"handshake failed: {status}")
        expected = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
        if expected.encode() not in head:
            raise Closed("handshake failed: bad Sec-WebSocket-Accept")
        self.sock.settimeout(None)

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise Closed("connection closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, data, opcode=0x1):
        payload = data.encode() if isinstance(data, str) else data
        n = len(payload)
        header = bytes([0x80 | opcode])
        if n < 126:
            header += bytes([0x80 | n])
        elif n < 65536:
            header += bytes([0x80 | 126]) + struct.pack("!H", n)
        else:
            header += bytes([0x80 | 127]) + struct.pack("!Q", n)
        mask = os.urandom(4)
        self.sock.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

    def ready(self, timeout):
        if self.buf or (hasattr(self.sock, "pending") and self.sock.pending()):
            return True
        return bool(select.select([self.sock], [], [], timeout)[0])

    def recv(self):
        """Return the next text message (str); handles ping/pong/close/fragments."""
        parts, msg_op = [], None
        while True:
            b1, b2 = self._read(2)
            fin, op = b1 & 0x80, b1 & 0x0F
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack("!H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", self._read(8))[0]
            mask = self._read(4) if b2 & 0x80 else None
            data = self._read(n)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if op == 0x8:
                code = struct.unpack("!H", data[:2])[0] if len(data) >= 2 else 1005
                try:
                    self.send(data[:2], 0x8)
                except OSError:
                    pass
                raise Closed(f"closed by server ({code})")
            if op == 0x9:
                self.send(data, 0xA)
                continue
            if op == 0xA:
                continue
            if op in (0x1, 0x2):
                msg_op, parts = op, [data]
            elif op == 0x0:
                parts.append(data)
            if fin and msg_op is not None:
                return b"".join(parts).decode("utf-8", "replace")

    def close(self):
        try:
            self.send(struct.pack("!H", 1000), 0x8)
        except OSError:
            pass
        self.sock.close()


def parse_args(argv):
    out, i = {}, 0
    while i < len(argv):
        if argv[i].startswith("--") and i + 1 < len(argv):
            out[argv[i][2:]] = argv[i + 1]
            i += 1
        i += 1
    return out


def main():
    a = parse_args(sys.argv[1:])
    channels = [c for c in a.get("channels", "payouts,big_payouts,rule_changes,firm_status").split(",") if c]
    firms = [f for f in a["firms"].split(",") if f] if a.get("firms") else None
    min_amount = float(a["min-amount"]) if a.get("min-amount") else None
    state = a.get("state", ".fundedlytics-cursor")
    max_events = int(a["max-events"]) if a.get("max-events") else None
    url = os.environ.get("FUNDEDLYTICS_WS_URL", "wss://fundedlytics.com/ws")
    key = os.environ.get("FUNDEDLYTICS_API_KEY", "")
    headers = {"X-API-Key": key} if key else {}

    since = None
    if os.path.exists(state):
        since = open(state).read().strip() or None
    seen, received, backoff = set(), 0, 0.5

    while True:
        ws = None
        try:
            ws = WS(url, headers)
            sub = {"type": "subscribe", "channels": channels}
            if firms:
                sub["firms"] = firms
            if min_amount is not None:
                sub["minAmount"] = min_amount
            if since:
                sub["since"] = since
            ws.send(json.dumps(sub))
            print(f"[fundedlytics] connected{', resuming after ' + since if since else ''}", file=sys.stderr)
            last_ping = time.monotonic()
            while True:
                if time.monotonic() - last_ping >= 25:
                    ws.send('{"type":"ping"}')
                    last_ping = time.monotonic()
                if not ws.ready(1.0):
                    continue
                msg = json.loads(ws.recv())
                t = msg.get("type")
                if t == "hello":
                    backoff = 0.5
                elif t == "error":
                    print(f"[fundedlytics] server error {msg.get('code')}: {msg.get('message')}", file=sys.stderr)
                elif t == "event":
                    ev = msg["event"]
                    if ev["id"] in seen:
                        continue
                    seen.add(ev["id"])
                    print(json.dumps(ev), flush=True)
                    since = ev["id"]
                    with open(state, "w") as fh:
                        fh.write(since)
                    received += 1
                    if max_events and received >= max_events:
                        ws.close()
                        return
        except KeyboardInterrupt:
            return
        except (Closed, OSError, ValueError) as e:
            print(f"[fundedlytics] {e}; reconnecting in {backoff:.1f}s", file=sys.stderr)
            if ws:
                try:
                    ws.sock.close()
                except OSError:
                    pass
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)


if __name__ == "__main__":
    main()
