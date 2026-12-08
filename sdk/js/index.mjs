/*
 * homeday-ai-worker-server: lets a web app hand AI work to its users' own computers running Homeday AI Worker
 * (PROTOCOL.md). One file, no dependencies, Node 18+ (also Bun, Deno, Cloudflare Workers through fetch()).
 *
 *   const ai = new AiWorker({ name: "My App", linkUrl: "https://app.example.com/ai-worker/link", secret: process.env.AI_WORKER_SECRET });
 *   app.all("/api/ai-worker", ai.node());                       // the endpoint the worker talks to
 *   app.all("/ai-worker/link", (req, res) => ai.nodeLinkPage(req, res, { user: req.user?.id, userLabel: req.user?.email }));
 *   const { output } = await ai.run({ user: req.user.id, prompt: "สรุปข้อความนี้ …" });
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const PROTOCOL = 1;
const MIN = 60_000;
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const sha256 = (text) => createHash("sha256").update(text).digest("base64url");
const now = () => Date.now();

/** What a job asks for that not every engine can do (worker info.can; older workers send none). */
const DEFAULT_CAN = { claude: ["web", "input"], codex: ["web", "input", "image"], gemini: ["web", "input"], copilot: ["web", "input"], ollama: ["input"] };
const needs = (job) => [...new Set([...(job.tools || []).filter((t) => t === "web" || t === "image"), ...(job.input ? ["input"] : [])])];

export class AiWorkerError extends Error {
  /** code: "no_worker" (no computer took it in time), "failed", "limited" (the plan's limit), "timeout", "cancelled". */
  constructor(code, message, job) { super(message); this.name = "AiWorkerError"; this.code = code; this.job = job; }
}

/* ---------------------------------------------------------------- stores ---------------------------------------------------------------- */

/**
 * Keeps everything in memory: for trying it out, tests and a single server process. Anything else implements the
 * same methods over its own database (SqliteStore below is one).
 */
export class MemoryStore {
  constructor() { this.c = new Map(); this.j = new Map(); this.codes = new Map(); this.nextC = 1; this.nextJ = 1; }
  async addConnection(conn) { const id = this.nextC++; this.c.set(id, { ...conn, id }); return id; }
  async connectionByToken(tokenHash) { for (const c of this.c.values()) if (c.tokenHash === tokenHash) return { ...c }; return null; }
  async connection(id) { const c = this.c.get(Number(id)); return c ? { ...c } : null; }
  async updateConnection(id, patch) { const c = this.c.get(Number(id)); if (c) Object.assign(c, patch); }
  async connections(user) { return [...this.c.values()].filter((c) => c.user === String(user)).map((c) => ({ ...c })); }
  async saveCode(hash, data) { this.codes.set(hash, data); }
  async takeCode(hash) { const d = this.codes.get(hash); this.codes.delete(hash); return d || null; }
  async addJob(job) { const id = this.nextJ++; this.j.set(id, { ...job, id }); return id; }
  async job(id) { const j = this.j.get(Number(id)); return j ? structuredClone(j) : null; }
  /** Applies patch; with ifStatus, only while the job still has that status. Resolves whether it did. */
  async updateJob(id, patch, ifStatus) {
    const j = this.j.get(Number(id));
    if (!j || (ifStatus && j.status !== ifStatus)) return false;
    Object.assign(j, patch);
    return true;
  }
  async queuedJobs(user, limit) { return [...this.j.values()].filter((j) => j.user === String(user) && j.status === "queued").slice(0, limit).map((j) => structuredClone(j)); }
  async runningJobs(connectionId) { return [...this.j.values()].filter((j) => j.status === "running" && j.claimedBy === Number(connectionId)).map((j) => structuredClone(j)); }
}

/** SQLite through node:sqlite (Node 22.5+): one file, survives restarts, fine for one server. */
export class SqliteStore {
  constructor(file = "ai-worker.db") { this.file = file; this.db = null; }
  async open() {
    if (this.db) return this.db;
    const { DatabaseSync } = await import("node:sqlite");
    this.db = new DatabaseSync(this.file);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS hdw_connections (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hdw_codes (hash TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hdw_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, status TEXT NOT NULL, claimed_by INTEGER, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS hdw_jobs_queue ON hdw_jobs (user, status);`);
    return this.db;
  }
  async addConnection(conn) { const db = await this.open(); return Number(db.prepare("INSERT INTO hdw_connections (user, token_hash, data) VALUES (?, ?, ?)").run(conn.user, conn.tokenHash, JSON.stringify(conn)).lastInsertRowid); }
  async #conn(row) { return row ? { ...JSON.parse(row.data), id: row.id } : null; }
  async connectionByToken(hash) { const db = await this.open(); return this.#conn(db.prepare("SELECT * FROM hdw_connections WHERE token_hash = ?").get(hash)); }
  async connection(id) { const db = await this.open(); return this.#conn(db.prepare("SELECT * FROM hdw_connections WHERE id = ?").get(Number(id))); }
  async updateConnection(id, patch) { const c = await this.connection(id); if (c) (await this.open()).prepare("UPDATE hdw_connections SET data = ? WHERE id = ?").run(JSON.stringify({ ...c, ...patch, id: undefined }), Number(id)); }
  async connections(user) { const db = await this.open(); return db.prepare("SELECT * FROM hdw_connections WHERE user = ? ORDER BY id").all(String(user)).map((r) => ({ ...JSON.parse(r.data), id: r.id })); }
  async saveCode(hash, data) { (await this.open()).prepare("INSERT OR REPLACE INTO hdw_codes (hash, data) VALUES (?, ?)").run(hash, JSON.stringify(data)); }
  async takeCode(hash) { const db = await this.open(); const row = db.prepare("DELETE FROM hdw_codes WHERE hash = ? RETURNING data").get(hash); return row ? JSON.parse(row.data) : null; }
  async addJob(job) { const db = await this.open(); return Number(db.prepare("INSERT INTO hdw_jobs (user, status, claimed_by, data) VALUES (?, ?, ?, ?)").run(job.user, job.status, null, JSON.stringify(job)).lastInsertRowid); }
  #job(row) { return row ? { ...JSON.parse(row.data), id: row.id, status: row.status, claimedBy: row.claimed_by ?? null } : null; }
  async job(id) { const db = await this.open(); return this.#job(db.prepare("SELECT * FROM hdw_jobs WHERE id = ?").get(Number(id))); }
  async updateJob(id, patch, ifStatus) {
    const db = await this.open();
    const job = await this.job(id);
    if (!job || (ifStatus && job.status !== ifStatus)) return false;
    const next = { ...job, ...patch };
    const sql = `UPDATE hdw_jobs SET status = ?, claimed_by = ?, data = ? WHERE id = ?${ifStatus ? " AND status = ?" : ""}`;
    const args = [next.status, next.claimedBy ?? null, JSON.stringify({ ...next, id: undefined }), Number(id), ...(ifStatus ? [ifStatus] : [])];
    return db.prepare(sql).run(...args).changes > 0;
  }
  async queuedJobs(user, limit) { const db = await this.open(); return db.prepare("SELECT * FROM hdw_jobs WHERE user = ? AND status = 'queued' ORDER BY id LIMIT ?").all(String(user), limit).map((r) => this.#job(r)); }
  async runningJobs(connectionId) { const db = await this.open(); return db.prepare("SELECT * FROM hdw_jobs WHERE status = 'running' AND claimed_by = ?").all(Number(connectionId)).map((r) => this.#job(r)); }
}

/* ---------------------------------------------------------------- allow page ---------------------------------------------------------------- */

const TEXTS = {
  en: { title: "Allow this computer?", ask: (c, a, u) => `Let the computer <b>${c}</b> run the AI work of <b>${u}</b> on ${a}? It uses that computer's own AI plans.`, allow: "Allow", deny: "Don't allow", bad: "This link is not valid. Start again from Homeday AI Worker on your computer.", signin: "Sign in first." },
  th: { title: "อนุญาตเครื่องนี้ไหม?", ask: (c, a, u) => `ให้เครื่อง <b>${c}</b> ทำงาน AI ของ <b>${u}</b> ใน ${a} ไหม? งานจะใช้แพ็กเกจ AI ของเครื่องนั้นเอง`, allow: "อนุญาต", deny: "ไม่อนุญาต", bad: "ลิงก์นี้ใช้ไม่ได้ เริ่มใหม่จาก Homeday AI Worker บนเครื่องของคุณ", signin: "ล็อกอินก่อน" },
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const CALLBACK = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}\/callback$/;
const PAGE_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'; form-action 'self' http://127.0.0.1:* http://localhost:*", "Referrer-Policy": "no-referrer" };

/* ---------------------------------------------------------------- the server side ---------------------------------------------------------------- */

export class AiWorker {
  /**
   * name: your app's name (shown on the worker). linkUrl: the full address of your allow page (same site as the
   * endpoint). secret: any long random string, the same on every server of the app (signs the allow form).
   * store: MemoryStore (default), SqliteStore or your own. lang: "en" or "th" for the allow page.
   */
  constructor({ name, linkUrl, secret, store, lang = "en", heartbeatMs = 2 * MIN } = {}) {
    if (!name) throw new Error("AiWorker: name is required");
    this.name = name;
    this.linkUrl = linkUrl || "";
    this.secret = secret || b64url(randomBytes(32));
    this.store = store || new MemoryStore();
    this.texts = TEXTS[lang] || TEXTS.en;
    this.heartbeatMs = heartbeatMs;
  }

  /* --- the endpoint (PROTOCOL.md): GET answers who the app is, POST {action} does the rest --- */

  /** Handles one call to the endpoint. Resolves { status, body } (body is JSON-ready). */
  async handle({ method = "POST", body = {}, authorization = "" } = {}) {
    if (method === "GET") return { status: 200, body: { protocol: PROTOCOL, name: this.name, link: this.linkUrl } };
    if (method !== "POST") return { status: 405, body: { error: "method not allowed" } };
    try {
      if (body.action === "link") return await this.#link(body);
      const token = /^Bearer\s+(\S+)$/i.exec(authorization || "")?.[1];
      const conn = token ? await this.store.connectionByToken(sha256(token)) : null;
      if (!conn || conn.status !== "active") return { status: 401, body: { error: "unknown or revoked token" } };
      switch (body.action) {
        case "poll": return { status: 200, body: await this.#poll(conn, body) };
        case "input": return { status: 200, body: await this.#input(conn, body) };
        case "progress": return { status: 200, body: await this.#progress(conn, body) };
        case "finish": return { status: 200, body: await this.#finish(conn, body) };
        default: return { status: 400, body: { error: "unknown action" } };
      }
    } catch (error) {
      return { status: 500, body: { error: error?.message || "error" } };
    }
  }

  async #link({ code, verifier }) {
    if (typeof code !== "string" || typeof verifier !== "string") return { status: 400, body: { error: "code and verifier are required" } };
    const saved = await this.store.takeCode(sha256(code));
    if (!saved || saved.expiresAt < now() || sha256(verifier) !== saved.challenge) return { status: 400, body: { error: "invalid or expired code" } };
    const token = `hdw_${b64url(randomBytes(32))}`;
    await this.store.addConnection({ user: saved.user, userLabel: saved.userLabel || "", name: saved.computer || "computer", tokenHash: sha256(token), status: "active", info: {}, seenAt: 0, limitedUntil: 0, createdAt: now() });
    return { status: 200, body: { token, name: this.name, account: saved.userLabel || "" } };
  }

  async #poll(conn, { free = 0, running = [], info = {} }) {
    const t = now();
    await this.store.updateConnection(conn.id, { seenAt: t, info, name: String(info.name || conn.name).slice(0, 100) });
    const stop = [];
    for (const id of Array.isArray(running) ? running : []) {
      const job = await this.store.job(id);
      if (job && job.status === "running" && job.claimedBy === conn.id) await this.store.updateJob(id, { beatAt: t }, "running");
      else stop.push(id);
    }
    for (const job of await this.store.runningJobs(conn.id)) {
      if (t - (job.beatAt || job.claimedAt) > this.heartbeatMs) await this.store.updateJob(job.id, { status: "failed", error: "the computer stopped answering", finishedAt: t }, "running");
    }
    if (conn.limitedUntil > t) return { status: "limited", limitedUntil: new Date(conn.limitedUntil).toISOString(), jobs: [], stop };
    const engines = String(info.engines || "").split(",").filter(Boolean);
    const can = (engine) => String(info.can?.[engine] ?? "").split(",").filter(Boolean).concat(info.can ? [] : DEFAULT_CAN[engine] || []);
    const jobs = [];
    for (const job of free > 0 ? await this.store.queuedJobs(conn.user, 50) : []) {
      if (jobs.length >= free) break;
      if (job.connection && Number(job.connection) !== conn.id) continue;
      const want = needs(job);
      const engine = (job.engine ? [job.engine] : engines).find((e) => engines.includes(e) && want.every((w) => can(e).includes(w)));
      if (!engine) continue;
      if (await this.store.updateJob(job.id, { status: "running", engine, claimedBy: conn.id, claimedAt: t, beatAt: t }, "queued")) {
        jobs.push({ id: job.id, engine, model: job.model || "", system: job.system || "", prompt: job.prompt || "", label: job.label || "", tools: job.tools || [], ...(job.maxTurns ? { maxTurns: job.maxTurns } : {}), input: Boolean(job.input) });
      }
    }
    return { status: "active", limitedUntil: null, jobs, stop };
  }

  async #mine(conn, id) { const job = await this.store.job(id); return job && job.status === "running" && job.claimedBy === conn.id ? job : null; }

  async #input(conn, { id }) { const job = await this.#mine(conn, id); return { content: job?.input || [] }; }

  async #progress(conn, { id, output = "" }) {
    const job = await this.#mine(conn, id);
    if (!job) return { keep: false };
    await this.store.updateJob(id, { output: String(output), beatAt: now() }, "running");
    return { keep: true };
  }

  async #finish(conn, msg) {
    const job = await this.#mine(conn, msg.id);
    if (!job) return { ok: false };
    const failed = Boolean(msg.error);
    await this.store.updateJob(msg.id, {
      status: failed ? "failed" : "done", output: failed ? "" : String(msg.output || ""), error: failed ? String(msg.error) : "", limited: Boolean(msg.limited),
      images: Array.isArray(msg.images) ? msg.images : [], sources: Array.isArray(msg.sources) ? msg.sources : [], usage: msg.usage || {},
      engine: msg.engine || job.engine, model: msg.model || job.model || "", finishedAt: now(), input: null,
    }, "running");
    if (msg.limited) await this.store.updateConnection(conn.id, { limitedUntil: Date.parse(msg.resetsAt || "") || now() + 60 * MIN });
    return { ok: true };
  }

  /* --- the allow page: your login decides `user`; it must be signed in --- */

  #sign(...parts) { return createHmac("sha256", this.secret).update(parts.join("\n")).digest("base64url"); }

  /**
   * The "allow this computer" page. method/query/form: the request; user: the signed-in user's id (empty: not
   * signed in, send them to sign in first); userLabel: what to show (email, name). Resolves { status, headers, body }.
   */
  async linkPage({ method = "GET", query = {}, form = {}, user, userLabel = "" } = {}) {
    const p = method === "POST" ? form : query;
    const { name = "", challenge = "", state = "", callback = "" } = p;
    const html = (status, inner) => ({ status, headers: PAGE_HEADERS, body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(this.texts.title)}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px">${inner}</body>` });
    if (!user) return html(401, `<p>${esc(this.texts.signin)}</p>`);
    if (!CALLBACK.test(callback) || !/^[\w-]{20,100}$/.test(challenge) || !state || String(state).length > 200) return html(400, `<p>${esc(this.texts.bad)}</p>`);
    const sig = this.#sign(user, name, challenge, state, callback);
    if (method !== "POST") {
      const hidden = Object.entries({ name, challenge, state, callback, sig }).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join("");
      return html(200, `<h2>${esc(this.texts.title)}</h2><p>${this.texts.ask(esc(name || "?"), esc(this.name), esc(userLabel || user))}</p>
        <form method="post">${hidden}<button name="decision" value="allow" style="font:inherit;padding:8px 18px">${esc(this.texts.allow)}</button>
        <button name="decision" value="deny" style="font:inherit;padding:8px 18px;margin-left:8px">${esc(this.texts.deny)}</button></form>`);
    }
    const given = Buffer.from(String(form.sig || ""));
    if (given.length !== Buffer.from(sig).length || !timingSafeEqual(given, Buffer.from(sig))) return html(400, `<p>${esc(this.texts.bad)}</p>`);
    const back = new URL(callback);
    back.searchParams.set("state", state);
    if (form.decision === "allow") {
      const code = b64url(randomBytes(32));
      await this.store.saveCode(sha256(code), { user: String(user), userLabel, challenge, computer: String(name).slice(0, 100), expiresAt: now() + 10 * MIN });
      back.searchParams.set("code", code);
    } else back.searchParams.set("error", "denied");
    return { status: 302, headers: { ...PAGE_HEADERS, Location: back.toString() }, body: "" };
  }

  /* --- keys, computers --- */

  /** A key for a computer without a browser: paste it in the worker ("เพิ่มระบบ"). endpoint: your endpoint's full URL. */
  async createKey(user, { endpoint, userLabel = "", computer = "key" } = {}) {
    if (!endpoint) throw new Error("createKey: endpoint is required");
    const token = `hdw_${b64url(randomBytes(32))}`;
    await this.store.addConnection({ user: String(user), userLabel, name: computer, tokenHash: sha256(token), status: "active", info: {}, seenAt: 0, limitedUntil: 0, createdAt: now() });
    return `hdw1.${b64url(JSON.stringify({ u: endpoint, t: token, n: this.name }))}`;
  }

  /** The user's computers: { id, name, online (seen in the last 30 s), engines, info, status, seenAt }. */
  async computers(user) {
    return (await this.store.connections(user)).map(({ tokenHash: _t, ...c }) => ({ ...c, online: c.status === "active" && now() - (c.seenAt || 0) < 30_000, engines: String(c.info?.engines || "").split(",").filter(Boolean) }));
  }

  /** Stops a computer: its next call gets 401. */
  async revoke(user, id) { const c = await this.store.connection(id); if (c && c.user === String(user)) await this.store.updateConnection(id, { status: "revoked" }); }

  /* --- running AI work --- */

  /**
   * Queues a job for one of the user's computers. Resolves its id. job: { user, prompt, system, engine (any when left
   * out), model, tools (["web"], ["image"] to create pictures), images ([{ data: base64 or Buffer, mediaType }]),
   * input (Claude content blocks, instead of images), label, maxTurns, computer (one computer's id only) }.
   */
  async submit(job) {
    if (!job?.user) throw new Error("submit: user is required");
    const images = (job.images || []).map((img) => ({ type: img.mediaType === "application/pdf" ? "document" : "image", source: { type: "base64", media_type: img.mediaType || "image/png", data: Buffer.isBuffer(img.data) ? img.data.toString("base64") : String(img.data) } }));
    const input = [...(job.input || []), ...images];
    return this.store.addJob({
      user: String(job.user), connection: job.computer ?? null, engine: job.engine || "", model: job.model || "", system: job.system || "", prompt: job.prompt || "",
      tools: job.tools || [], maxTurns: job.maxTurns || 0, label: String(job.label || "").slice(0, 120), input: input.length ? input : null,
      status: "queued", output: "", images: [], sources: [], usage: {}, error: "", createdAt: now(), claimedBy: null,
    });
  }

  /** A job as it is now: { id, status: queued | running | done | failed | expired | cancelled, output (so far), images, … }. */
  async job(id) { const j = await this.store.job(id); if (j) delete j.input; return j; }

  async cancel(id) { for (const s of ["queued", "running"]) if (await this.store.updateJob(id, { status: "cancelled", finishedAt: now() }, s)) return true; return false; }

  /**
   * Queues a job and waits for the answer. Resolves { output, images, sources, engine, model, usage }; rejects with
   * an AiWorkerError: "no_worker" when no computer took it within `wait` ms (use your API instead), "failed",
   * "limited", "timeout". onProgress(textSoFar) is called as the answer is written.
   */
  async run(job, { wait = 30_000, timeout = 20 * MIN, every = 400, onProgress } = {}) {
    const id = await this.submit(job);
    const started = now();
    let shown = "";
    for (;;) {
      await new Promise((r) => setTimeout(r, every));
      const j = await this.store.job(id);
      if (!j) throw new AiWorkerError("failed", "job disappeared");
      if (j.status === "queued" && now() - started > wait && (await this.store.updateJob(id, { status: "expired", finishedAt: now() }, "queued"))) throw new AiWorkerError("no_worker", "no computer took the job", j);
      if (j.status === "running") {
        if (onProgress && j.output && j.output !== shown) { shown = j.output; onProgress(shown); }
        if (now() - (j.beatAt || j.claimedAt) > this.heartbeatMs && (await this.store.updateJob(id, { status: "failed", error: "the computer stopped answering", finishedAt: now() }, "running"))) throw new AiWorkerError("failed", "the computer stopped answering", j);
      }
      if (j.status === "done") return { id, output: j.output, images: j.images || [], sources: j.sources || [], engine: j.engine, model: j.model, usage: j.usage || {} };
      if (j.status === "failed") throw new AiWorkerError(j.limited ? "limited" : "failed", j.error || "failed", j);
      if (j.status === "cancelled") throw new AiWorkerError("cancelled", "cancelled", j);
      if (now() - started > timeout) { await this.cancel(id); throw new AiWorkerError("timeout", "took too long", j); }
    }
  }

  /* --- adapters --- */

  /** For fetch-style servers (Next.js route handlers, Hono, Bun, Deno, Workers): export const GET = POST = (req) => ai.fetch(req). */
  async fetch(request) {
    let body = {};
    if (request.method === "POST") { try { body = await request.json(); } catch { body = {}; } }
    const out = await this.handle({ method: request.method, body, authorization: request.headers.get("authorization") || "" });
    return new Response(JSON.stringify(out.body), { status: out.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }

  /** For Node's http and Express / Fastify (raw): app.all("/api/ai-worker", ai.node()). Reads the body itself (up to 50 MB: pictures). */
  node({ limit = 50 * 1024 * 1024 } = {}) {
    return async (req, res) => {
      let body = req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) ? req.body : null;
      if (!body && req.method === "POST") {
        let raw = "";
        let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > limit) { res.writeHead(413); return res.end(); } raw += chunk; }
        try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
      }
      const out = await this.handle({ method: req.method, body: body || {}, authorization: req.headers.authorization || "" });
      res.writeHead(out.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(out.body));
    };
  }

  /** The allow page on Node's http / Express: ai.nodeLinkPage(req, res, { user, userLabel }). */
  async nodeLinkPage(req, res, { user, userLabel } = {}) {
    const url = new URL(req.url, "http://x");
    let form = req.body && typeof req.body === "object" ? req.body : {};
    if (req.method === "POST" && !Object.keys(form).length) {
      let raw = "";
      for await (const chunk of req) { raw += chunk; if (raw.length > 20_000) break; }
      form = Object.fromEntries(new URLSearchParams(raw));
    }
    const out = await this.linkPage({ method: req.method, query: Object.fromEntries(url.searchParams), form, user, userLabel });
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  }
}
