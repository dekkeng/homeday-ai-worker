"""
homeday-ai-worker-server: lets a web app hand AI work to its users' own computers running Homeday AI Worker
(PROTOCOL.md). One file, standard library only, Python 3.8+. Works with Flask, Django, FastAPI or anything else:

    ai = AiWorker(name="My App", link_url="https://app.example.com/ai-worker/link", secret=os.environ["AI_WORKER_SECRET"],
                  store=SQLiteStore("ai-worker.db"))
    status, body = ai.handle(request.method, request.get_json(silent=True) or {}, request.headers.get("Authorization", ""))
    result = ai.run(user=current_user.id, prompt="สรุปข้อความนี้ …")   # {"output": ..., "images": [...], ...}
"""
import base64
import copy
import hashlib
import hmac
import html
import json
import os
import re
import sqlite3
import threading
import time
from urllib.parse import urlencode

__all__ = ["AiWorker", "AiWorkerError", "MemoryStore", "SQLiteStore", "PROTOCOL"]
PROTOCOL = 1
MIN = 60.0


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _sha256(text: str) -> str:
    return _b64url(hashlib.sha256(text.encode()).digest())


def _now() -> float:
    return time.time()


DEFAULT_CAN = {"claude": ["web", "input"], "codex": ["web", "input", "image"], "antigravity": ["web", "input"], "gemini": ["web", "input"], "copilot": ["web", "input"], "ollama": ["input"]}


def _same_id(a, b) -> bool:
    """The same computer: a store may keep ids as numbers or as strings (uuids)."""
    return a is not None and b is not None and str(a) == str(b)


def _needs(job):
    want = [t for t in (job.get("tools") or []) if t in ("web", "image", "video")]
    if job.get("input"):
        want.append("input")
    return set(want)


class AiWorkerError(Exception):
    """code: "no_worker" (no computer took it in time), "failed", "limited" (the plan's limit), "timeout", "cancelled"."""

    def __init__(self, code, message, job=None):
        super().__init__(message)
        self.code = code
        self.job = job


# ------------------------------------------------------------------ stores ------------------------------------------------------------------


class MemoryStore:
    """Everything in memory: for trying it out, tests and a single server process."""

    def __init__(self):
        self._lock = threading.RLock()
        self._c, self._j, self._codes = {}, {}, {}
        self._next_c = self._next_j = 1

    def add_connection(self, conn):
        with self._lock:
            cid = self._next_c
            self._next_c += 1
            self._c[cid] = dict(conn, id=cid)
            return cid

    def connection_by_token(self, token_hash):
        with self._lock:
            return next((dict(c) for c in self._c.values() if c["token_hash"] == token_hash), None)

    def connection(self, cid):
        with self._lock:
            c = self._c.get(int(cid))
            return dict(c) if c else None

    def update_connection(self, cid, patch):
        with self._lock:
            if int(cid) in self._c:
                self._c[int(cid)].update(patch)

    def connections(self, user):
        with self._lock:
            return [dict(c) for c in self._c.values() if c["user"] == str(user)]

    def save_code(self, h, data):
        with self._lock:
            self._codes[h] = data

    def take_code(self, h):
        with self._lock:
            return self._codes.pop(h, None)

    def add_job(self, job):
        with self._lock:
            jid = self._next_j
            self._next_j += 1
            self._j[jid] = dict(job, id=jid)
            return jid

    def job(self, jid):
        with self._lock:
            j = self._j.get(int(jid))
            return copy.deepcopy(j) if j else None

    def update_job(self, jid, patch, if_status=None):
        """Applies patch; with if_status, only while the job still has that status. Returns whether it did."""
        with self._lock:
            j = self._j.get(int(jid))
            if not j or (if_status and j["status"] != if_status):
                return False
            j.update(patch)
            return True

    def queued_jobs(self, user, limit):
        with self._lock:
            return [copy.deepcopy(j) for j in self._j.values() if j["user"] == str(user) and j["status"] == "queued"][:limit]

    def running_jobs(self, connection_id):
        with self._lock:
            return [copy.deepcopy(j) for j in self._j.values() if j["status"] == "running" and j.get("claimed_by") == int(connection_id)]


class SQLiteStore:
    """SQLite (standard library): one file, survives restarts, safe across threads and processes of one server."""

    def __init__(self, path="ai-worker.db"):
        self._lock = threading.RLock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=10)
        self._db.row_factory = sqlite3.Row
        self._db.executescript(
            """PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS hdw_connections (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS hdw_codes (hash TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS hdw_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, status TEXT NOT NULL, claimed_by INTEGER, data TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS hdw_jobs_queue ON hdw_jobs (user, status);"""
        )

    def _q(self, sql, *args):
        with self._lock:
            return self._db.execute(sql, args)

    @staticmethod
    def _conn(row):
        return dict(json.loads(row["data"]), id=row["id"]) if row else None

    def add_connection(self, conn):
        return self._q("INSERT INTO hdw_connections (user, token_hash, data) VALUES (?, ?, ?)", conn["user"], conn["token_hash"], json.dumps(conn)).lastrowid

    def connection_by_token(self, h):
        return self._conn(self._q("SELECT * FROM hdw_connections WHERE token_hash = ?", h).fetchone())

    def connection(self, cid):
        return self._conn(self._q("SELECT * FROM hdw_connections WHERE id = ?", int(cid)).fetchone())

    def update_connection(self, cid, patch):
        with self._lock:
            c = self.connection(cid)
            if c:
                c.update(patch)
                c.pop("id", None)
                self._q("UPDATE hdw_connections SET data = ? WHERE id = ?", json.dumps(c), int(cid))

    def connections(self, user):
        return [self._conn(r) for r in self._q("SELECT * FROM hdw_connections WHERE user = ? ORDER BY id", str(user)).fetchall()]

    def save_code(self, h, data):
        self._q("INSERT OR REPLACE INTO hdw_codes (hash, data) VALUES (?, ?)", h, json.dumps(data))

    def take_code(self, h):
        with self._lock:
            row = self._q("SELECT data FROM hdw_codes WHERE hash = ?", h).fetchone()
            self._q("DELETE FROM hdw_codes WHERE hash = ?", h)
            return json.loads(row["data"]) if row else None

    def add_job(self, job):
        return self._q("INSERT INTO hdw_jobs (user, status, claimed_by, data) VALUES (?, ?, NULL, ?)", job["user"], job["status"], json.dumps(job)).lastrowid

    @staticmethod
    def _job(row):
        return dict(json.loads(row["data"]), id=row["id"], status=row["status"], claimed_by=row["claimed_by"]) if row else None

    def job(self, jid):
        return self._job(self._q("SELECT * FROM hdw_jobs WHERE id = ?", int(jid)).fetchone())

    def update_job(self, jid, patch, if_status=None):
        with self._lock:
            j = self.job(jid)
            if not j or (if_status and j["status"] != if_status):
                return False
            j.update(patch)
            data = {k: v for k, v in j.items() if k != "id"}
            sql = "UPDATE hdw_jobs SET status = ?, claimed_by = ?, data = ? WHERE id = ?" + (" AND status = ?" if if_status else "")
            args = [j["status"], j.get("claimed_by"), json.dumps(data), int(jid)] + ([if_status] if if_status else [])
            return self._q(sql, *args).rowcount > 0

    def queued_jobs(self, user, limit):
        return [self._job(r) for r in self._q("SELECT * FROM hdw_jobs WHERE user = ? AND status = 'queued' ORDER BY id LIMIT ?", str(user), limit).fetchall()]

    def running_jobs(self, connection_id):
        return [self._job(r) for r in self._q("SELECT * FROM hdw_jobs WHERE status = 'running' AND claimed_by = ?", int(connection_id)).fetchall()]


# ------------------------------------------------------------------ allow page ------------------------------------------------------------------

TEXTS = {
    "en": {"title": "Allow this computer?", "ask": "Let the computer <b>{c}</b> run the AI work of <b>{u}</b> on {a}? It uses that computer's own AI plans.",
           "allow": "Allow", "deny": "Don't allow", "bad": "This link is not valid. Start again from Homeday AI Worker on your computer.", "signin": "Sign in first."},
    "th": {"title": "อนุญาตเครื่องนี้ไหม?", "ask": "ให้เครื่อง <b>{c}</b> ทำงาน AI ของ <b>{u}</b> ใน {a} ไหม? งานจะใช้แพ็กเกจ AI ของเครื่องนั้นเอง",
           "allow": "อนุญาต", "deny": "ไม่อนุญาต", "bad": "ลิงก์นี้ใช้ไม่ได้ เริ่มใหม่จาก Homeday AI Worker บนเครื่องของคุณ", "signin": "ล็อกอินก่อน"},
}
CALLBACK = re.compile(r"^http://(127\.0\.0\.1|localhost):\d{1,5}/callback$")
PAGE_HEADERS = {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY",
                "Content-Security-Policy": "frame-ancestors 'none'; form-action 'self' http://127.0.0.1:* http://localhost:*", "Referrer-Policy": "no-referrer"}


def _esc(value):
    return html.escape(str(value if value is not None else ""), quote=True)


# ------------------------------------------------------------------ the server side ------------------------------------------------------------------


class AiWorker:
    """
    name: your app's name (shown on the worker). link_url: the full address of your allow page (same site as the
    endpoint). secret: any long random string, the same on every server of the app (signs the allow form).
    store: MemoryStore (default), SQLiteStore or your own with the same methods. lang: "en" or "th".
    """

    def __init__(self, name, link_url, secret=None, store=None, lang="en", heartbeat=120):
        self.name = name
        self.link_url = link_url
        self.secret = (secret or _b64url(os.urandom(32))).encode()
        self.store = store or MemoryStore()
        self.texts = TEXTS.get(lang, TEXTS["en"])
        self.heartbeat = heartbeat

    # --- the endpoint (PROTOCOL.md) ---

    def handle(self, method="POST", body=None, authorization=""):
        """One call to the endpoint. Returns (status, body_dict): send body_dict as JSON."""
        body = body or {}
        if method == "GET":
            return 200, {"protocol": PROTOCOL, "name": self.name, "link": self.link_url}
        if method != "POST":
            return 405, {"error": "method not allowed"}
        try:
            if body.get("action") == "link":
                return self._link(body)
            m = re.match(r"^Bearer\s+(\S+)$", authorization or "", re.I)
            conn = self.store.connection_by_token(_sha256(m.group(1))) if m else None
            if not conn or conn.get("status") != "active":
                return 401, {"error": "unknown or revoked token"}
            action = {"poll": self._poll, "input": self._input, "progress": self._progress, "finish": self._finish}.get(body.get("action"))
            return (200, action(conn, body)) if action else (400, {"error": "unknown action"})
        except Exception as error:  # noqa: BLE001
            return 500, {"error": str(error)}

    def _link(self, body):
        code, verifier = body.get("code"), body.get("verifier")
        if not isinstance(code, str) or not isinstance(verifier, str):
            return 400, {"error": "code and verifier are required"}
        saved = self.store.take_code(_sha256(code))
        if not saved or saved["expires_at"] < _now() or _sha256(verifier) != saved["challenge"]:
            return 400, {"error": "invalid or expired code"}
        token = "hdw_" + _b64url(os.urandom(32))
        self.store.add_connection({"user": saved["user"], "user_label": saved.get("user_label", ""), "name": saved.get("computer") or "computer",
                                   "token_hash": _sha256(token), "status": "active", "info": {}, "seen_at": 0, "limited_until": 0, "created_at": _now()})
        return 200, {"token": token, "name": self.name, "account": saved.get("user_label", "")}

    def _poll(self, conn, body):
        t = _now()
        info = body.get("info") or {}
        self.store.update_connection(conn["id"], {"seen_at": t, "info": info, "name": str(info.get("name") or conn["name"])[:100]})
        stop = []
        for jid in body.get("running") or []:
            job = self.store.job(jid)
            if job and job["status"] == "running" and _same_id(job.get("claimed_by"), conn["id"]):
                self.store.update_job(jid, {"beat_at": t}, "running")
            else:
                stop.append(jid)
        for job in self.store.running_jobs(conn["id"]):
            if t - (job.get("beat_at") or job.get("claimed_at") or t) > self.heartbeat:
                self.store.update_job(job["id"], {"status": "failed", "error": "the computer stopped answering", "finished_at": t}, "running")
        # the computer's owner says the plan's limit came back early: hand work again (a job that hits it pauses anew)
        if body.get("retry") is True and (conn.get("limited_until") or 0) > t:
            self.store.update_connection(conn["id"], {"limited_until": 0})
            conn = {**conn, "limited_until": 0}
        if (conn.get("limited_until") or 0) > t:
            return {"status": "limited", "limitedUntil": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(conn["limited_until"])), "jobs": [], "stop": stop}
        engines = [e for e in str(info.get("engines") or "").split(",") if e]
        can_map = info.get("can")

        def can(e):
            return set(str(can_map.get(e, "")).split(",")) if isinstance(can_map, dict) else set(DEFAULT_CAN.get(e, []))

        free = int(body.get("free") or 0)
        jobs = []
        for job in self.store.queued_jobs(conn["user"], 50) if free > 0 else []:
            if len(jobs) >= free:
                break
            if job.get("connection") not in (None, "") and not _same_id(job["connection"], conn["id"]):
                continue
            want = _needs(job)
            engine = next((e for e in ([job["engine"]] if job.get("engine") else engines) if e in engines and want <= can(e)), None)
            if not engine:
                continue
            # no AI nor model named, and the worker has defaults (info.defaults): the worker picks its owner's default for the kind
            if not job.get("engine") and not job.get("model") and isinstance(info.get("defaults"), dict):
                engine = ""
            if self.store.update_job(job["id"], {"status": "running", "engine": engine, "claimed_by": conn["id"], "claimed_at": t, "beat_at": t}, "queued"):
                wire = {"id": job["id"], "engine": engine, "model": job.get("model") or "", "system": job.get("system") or "", "prompt": job.get("prompt") or "",
                        "label": job.get("label") or "", "tools": job.get("tools") or [], "input": bool(job.get("input"))}
                if job.get("max_turns"):
                    wire["maxTurns"] = job["max_turns"]
                jobs.append(wire)
        return {"status": "active", "limitedUntil": None, "jobs": jobs, "stop": stop}

    def _mine(self, conn, jid):
        job = self.store.job(jid) if jid is not None else None
        return job if job and job["status"] == "running" and _same_id(job.get("claimed_by"), conn["id"]) else None

    def _input(self, conn, body):
        job = self._mine(conn, body.get("id"))
        return {"content": (job or {}).get("input") or []}

    def _progress(self, conn, body):
        if not self._mine(conn, body.get("id")):
            return {"keep": False}
        self.store.update_job(body["id"], {"output": str(body.get("output") or ""), "beat_at": _now()}, "running")
        return {"keep": True}

    def _finish(self, conn, msg):
        job = self._mine(conn, msg.get("id"))
        if not job:
            return {"ok": False}
        failed = bool(msg.get("error"))
        self.store.update_job(msg["id"], {
            "status": "failed" if failed else "done", "output": "" if failed else str(msg.get("output") or ""), "error": str(msg.get("error") or ""),
            "limited": bool(msg.get("limited")), "images": msg.get("images") or [], "sources": msg.get("sources") or [], "usage": msg.get("usage") or {},
            "engine": msg.get("engine") or job.get("engine"), "model": msg.get("model") or job.get("model") or "", "finished_at": _now(), "input": None,
        }, "running")
        if msg.get("limited"):
            until = _now() + 60 * MIN
            try:
                from datetime import datetime
                until = datetime.fromisoformat(str(msg.get("resetsAt")).replace("Z", "+00:00")).timestamp()
            except (ValueError, TypeError):
                pass
            self.store.update_connection(conn["id"], {"limited_until": until})
        return {"ok": True}

    # --- the allow page: your login decides `user`; it must be signed in ---

    def _sign(self, *parts):
        return _b64url(hmac.new(self.secret, "\n".join(str(p) for p in parts).encode(), hashlib.sha256).digest())

    def link_page(self, method="GET", query=None, form=None, user=None, user_label=""):
        """
        The "allow this computer" page. query/form: dicts of the request; user: the signed-in user's id (None: not
        signed in, send them to sign in first). Returns (status, headers, body).
        """
        p = (form if method == "POST" else query) or {}
        name, challenge, state, callback = (str(p.get(k) or "") for k in ("name", "challenge", "state", "callback"))
        tx = self.texts

        def page(status, inner):
            return status, PAGE_HEADERS, ('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
                                          f'<title>{_esc(tx["title"])}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px">{inner}</body>')

        if not user:
            return page(401, f"<p>{_esc(tx['signin'])}</p>")
        if not CALLBACK.match(callback) or not re.match(r"^[\w-]{20,100}$", challenge) or not state or len(state) > 200:
            return page(400, f"<p>{_esc(tx['bad'])}</p>")
        sig = self._sign(user, name, challenge, state, callback)
        if method != "POST":
            hidden = "".join(f'<input type="hidden" name="{k}" value="{_esc(v)}">' for k, v in
                             (("name", name), ("challenge", challenge), ("state", state), ("callback", callback), ("sig", sig)))
            ask = tx["ask"].format(c=_esc(name or "?"), a=_esc(self.name), u=_esc(user_label or user))
            return page(200, f'<h2>{_esc(tx["title"])}</h2><p>{ask}</p><form method="post">{hidden}'
                             f'<button name="decision" value="allow" style="font:inherit;padding:8px 18px">{_esc(tx["allow"])}</button> '
                             f'<button name="decision" value="deny" style="font:inherit;padding:8px 18px;margin-left:8px">{_esc(tx["deny"])}</button></form>')
        if not hmac.compare_digest(str((form or {}).get("sig") or ""), sig):
            return page(400, f"<p>{_esc(tx['bad'])}</p>")
        params = {"state": state}
        if (form or {}).get("decision") == "allow":
            code = _b64url(os.urandom(32))
            self.store.save_code(_sha256(code), {"user": str(user), "user_label": user_label, "challenge": challenge, "computer": name[:100], "expires_at": _now() + 10 * MIN})
            params["code"] = code
        else:
            params["error"] = "denied"
        return 302, dict(PAGE_HEADERS, Location=f"{callback}?{urlencode(params)}"), ""

    # --- keys, computers ---

    def create_key(self, user, endpoint, user_label="", computer="key"):
        """A key for a computer without a browser: paste it in the worker ("เพิ่มระบบ"). endpoint: your endpoint's full URL."""
        token = "hdw_" + _b64url(os.urandom(32))
        self.store.add_connection({"user": str(user), "user_label": user_label, "name": computer, "token_hash": _sha256(token), "status": "active",
                                   "info": {}, "seen_at": 0, "limited_until": 0, "created_at": _now()})
        return "hdw1." + _b64url(json.dumps({"u": endpoint, "t": token, "n": self.name}).encode())

    def computers(self, user):
        """
        The user's computers: id, name, online (seen in the last 30 s plus its own interval), poll_seconds (how often it
        asks for work, 0 = not said), next_poll_at (when it should ask next), engines, info, status, seen_at.
        """
        out = []
        for c in self.store.connections(user):
            c.pop("token_hash", None)
            try:
                poll = max(0, min(86400, float((c.get("info") or {}).get("poll") or 0)))
            except (TypeError, ValueError):
                poll = 0
            c["poll_seconds"] = poll
            c["next_poll_at"] = (c.get("seen_at") or 0) + poll
            c["online"] = c.get("status") == "active" and _now() - (c.get("seen_at") or 0) < 30 + poll
            c["engines"] = [e for e in str((c.get("info") or {}).get("engines") or "").split(",") if e]
            out.append(c)
        return out

    def revoke(self, user, cid):
        c = self.store.connection(cid)
        if c and c["user"] == str(user):
            self.store.update_connection(cid, {"status": "revoked"})

    # --- running AI work ---

    def submit(self, user, prompt="", system="", engine="", model="", tools=None, images=None, input=None, label="", max_turns=0, computer=None, kind="text"):
        """
        Queues a job for one of the user's computers; returns its id. kind: "text", "image" or "video" (what to make).
        engine: left out = the computer owner's default AI for the kind (else the first that can do it); model goes with it.
        tools: ["web"], ["image"] (create pictures). images: [{"data": base64 str or bytes, "media_type": "image/png"}].
        """
        blocks = list(input or [])
        for img in images or []:
            data = img["data"]
            mt = img.get("media_type") or img.get("mediaType") or "image/png"
            blocks.append({"type": "document" if mt == "application/pdf" else "image",
                           "source": {"type": "base64", "media_type": mt, "data": base64.b64encode(data).decode() if isinstance(data, (bytes, bytearray)) else str(data)}})
        return self.store.add_job({
            "user": str(user), "connection": computer, "engine": engine or "", "model": model or "", "system": system or "", "prompt": prompt or "",
            "tools": list(dict.fromkeys(list(tools or []) + ([kind] if kind in ("image", "video") else []))), "max_turns": max_turns or 0, "label": str(label or "")[:120], "input": blocks or None, "status": "queued",
            "output": "", "images": [], "sources": [], "usage": {}, "error": "", "created_at": _now(), "claimed_by": None,
        })

    def job(self, jid):
        """A job as it is now: status queued | running | done | failed | expired | cancelled, output (so far), images, …"""
        j = self.store.job(jid)
        if j:
            j.pop("input", None)
        return j

    def cancel(self, jid):
        return any(self.store.update_job(jid, {"status": "cancelled", "finished_at": _now()}, s) for s in ("queued", "running"))

    def run(self, user, prompt="", wait=30, timeout=1200, every=0.4, on_progress=None, **job):
        """
        Queues a job and waits for the answer: {"output", "images", "sources", "engine", "model", "usage"}. Raises
        AiWorkerError: "no_worker" when no computer took it within `wait` seconds (use your API instead), "failed",
        "limited", "timeout". on_progress(text_so_far) is called as the answer is written.
        """
        jid = self.submit(user, prompt, **job)
        started, shown = _now(), ""
        while True:
            time.sleep(every)
            j = self.store.job(jid)
            if not j:
                raise AiWorkerError("failed", "job disappeared")
            if j["status"] == "queued" and _now() - started > wait and self.store.update_job(jid, {"status": "expired", "finished_at": _now()}, "queued"):
                raise AiWorkerError("no_worker", "no computer took the job", j)
            if j["status"] == "running":
                if on_progress and j.get("output") and j["output"] != shown:
                    shown = j["output"]
                    on_progress(shown)
                if _now() - (j.get("beat_at") or j.get("claimed_at") or _now()) > self.heartbeat and \
                        self.store.update_job(jid, {"status": "failed", "error": "the computer stopped answering", "finished_at": _now()}, "running"):
                    raise AiWorkerError("failed", "the computer stopped answering", j)
            if j["status"] == "done":
                return {"id": jid, "output": j["output"], "images": j.get("images") or [], "sources": j.get("sources") or [],
                        "engine": j.get("engine"), "model": j.get("model"), "usage": j.get("usage") or {}}
            if j["status"] == "failed":
                raise AiWorkerError("limited" if j.get("limited") else "failed", j.get("error") or "failed", j)
            if j["status"] == "cancelled":
                raise AiWorkerError("cancelled", "cancelled", j)
            if _now() - started > timeout:
                self.cancel(jid)
                raise AiWorkerError("timeout", "took too long", j)
