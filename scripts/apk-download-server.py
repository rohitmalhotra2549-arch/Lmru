#!/usr/bin/env python3
"""Serve only the verified latest APK as a browser download."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APK = Path(__file__).resolve().parents[1] / "artifacts" / "lmru-2.6.0-dev.apk"
SIZE = APK.stat().st_size

class Handler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.send_apk(head_only=True)

    def do_GET(self):
        self.send_apk(head_only=False)

    def send_apk(self, head_only=False):
        if self.path not in ("/", "/download", "/lmru-2.6.0-dev.apk"):
            self.send_error(404)
            return
        start, end = 0, SIZE - 1
        partial = False
        range_header = self.headers.get("Range", "")
        if range_header.startswith("bytes="):
            try:
                left, right = range_header[6:].split("-", 1)
                if left:
                    start = int(left)
                if right:
                    end = min(int(right), SIZE - 1)
                if start > end or start >= SIZE:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{SIZE}")
                    self.end_headers()
                    return
                partial = True
            except ValueError:
                pass
        length = end - start + 1
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", "application/vnd.android.package-archive")
        self.send_header("Content-Disposition", 'attachment; filename="lmru-2.6.0-dev.apk"')
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{SIZE}")
        self.end_headers()
        if not head_only:
            with APK.open("rb") as source:
                source.seek(start)
                remaining = length
                while remaining:
                    chunk = source.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

    def log_message(self, fmt, *args):
        print("[apk-download] " + fmt % args, flush=True)

print(f"Serving {APK.name} ({SIZE} bytes) on 0.0.0.0:8090", flush=True)
ThreadingHTTPServer(("0.0.0.0", 8090), Handler).serve_forever()
