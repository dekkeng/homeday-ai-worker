"""
A whole app in one file (standard library only): python server.py, then in Homeday AI Worker "เพิ่มระบบ" type
localhost:3000 and allow. POST /ask {"prompt": "..."} sends a prompt to your computer.
Everyone here is the user "demo": put your own login where current_user is.
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlsplit

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from homeday_ai_worker import AiWorker, AiWorkerError, MemoryStore  # noqa: E402

PORT = int(os.environ.get("PORT", "3000"))
BASE = os.environ.get("PUBLIC_URL", f"http://localhost:{PORT}")
ai = AiWorker(name="Example App (Python)", link_url=f"{BASE}/ai-worker/link", secret=os.environ.get("AI_WORKER_SECRET"), store=MemoryStore(), lang="th")


def current_user(_handler):
    return {"id": "demo", "email": "demo@example.com"}


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body, headers=None):
        data = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(status)
        for k, v in (headers or {"Content-Type": "application/json"}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n).decode() if n else ""

    def _route(self, method):
        url = urlsplit(self.path)
        user = current_user(self)
        if url.path == "/api/ai-worker":
            raw = self._body() if method == "POST" else ""
            try:
                body = json.loads(raw or "{}")
            except ValueError:
                body = {}
            status, out = ai.handle(method, body, self.headers.get("Authorization", ""))
            return self._send(status, out)
        if url.path == "/ai-worker/link":
            form = dict(parse_qsl(self._body())) if method == "POST" else {}
            status, headers, page = ai.link_page(method, dict(parse_qsl(url.query)), form, user and user["id"], user and user["email"])
            return self._send(status, page, headers)
        if url.path == "/key" and method == "POST":
            return self._send(200, {"key": ai.create_key(user["id"], f"{BASE}/api/ai-worker", user["email"])})
        if url.path == "/ask" and method == "POST":
            req = json.loads(self._body() or "{}")
            try:
                return self._send(200, ai.run(user["id"], req.get("prompt", ""), engine=req.get("engine") or "", wait=20))
            except AiWorkerError as error:  # error.code "no_worker": no computer is on, use your API here instead
                return self._send(200, {"error": str(error), "code": error.code})
        return self._send(200, f"Example App (Python): POST /ask, connect the worker to {BASE}", {"Content-Type": "text/plain; charset=utf-8"})

    def do_GET(self):  # noqa: N802
        self._route("GET")

    def do_POST(self):  # noqa: N802
        self._route("POST")

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Example App (Python): {BASE}", flush=True)
    server.serve_forever()
