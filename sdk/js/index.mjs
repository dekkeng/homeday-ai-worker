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
const DEFAULT_CAN = { claude: ["web", "input"], codex: ["web", "input", "image"], antigravity: ["web", "input"], gemini: ["web", "input"], copilot: ["web", "input"], ollama: ["input"] };
/** A job's tools with its kind: "image" / "video" jobs make one (a "text" job, the default, needs nothing more). */
const toolsOf = (job) => [...new Set([...(Array.isArray(job.tools) ? job.tools : []), ...(job.kind === "image" ? ["image"] : job.kind === "video" ? ["video"] : [])])];
const needs = (job) => [...new Set([...toolsOf(job).filter((t) => t === "web" || t === "image" || t === "video"), ...(job.input ? ["input"] : [])])];
/** A job's kind from what it asks for: "video", "image" or "text". */
const kindOf = (job) => { const tools = toolsOf(job); return tools.includes("video") ? "video" : tools.includes("image") ? "image" : "text"; };
/** The same computer: a store may keep ids as numbers or as strings (uuids). */
const sameId = (a, b) => a != null && b != null && String(a) === String(b);
const csv = (value) => String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** What a worker says about itself, as kept on the connection: short strings, numbers, and `can` / `models` (one comma list per engine). */
export function cleanInfo(value) {
  const out = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, item] of Object.entries(value).slice(0, 30)) {
    const name = key.slice(0, 40);
    if (typeof item === "string") out[name] = item.slice(0, 300);
    else if (typeof item === "number" || typeof item === "boolean") out[name] = item;
    else if ((name === "can" || name === "models" || name === "defaults") && item && typeof item === "object") out[name] = Object.fromEntries(Object.entries(item).slice(0, 12).map(([engine, list]) => [engine.slice(0, 30), String(list ?? "").slice(0, 2000)]));
  }
  return out;
}

/** The pictures in a finish message that are real base64 images (at most `max`, about `maxBytes` of base64 in all). */
export function cleanImages(value, { max = 4, maxBytes = 40_000_000 } = {}) {
  const out = [];
  let size = 0;
  for (const block of Array.isArray(value) ? value.slice(0, 8) : []) {
    const source = block?.source;
    if (block?.type !== "image" || source?.type !== "base64" || !/^image\/(png|jpeg|webp|gif)$/.test(String(source.media_type))) continue;
    if (typeof source.data !== "string" || !source.data || !/^[A-Za-z0-9+/=\r\n]+$/.test(source.data.slice(0, 200))) continue;
    size += source.data.length;
    if (size > maxBytes || out.length >= max) break;
    out.push({ type: "image", source: { type: "base64", media_type: source.media_type, data: source.data } });
  }
  return out;
}

/**
 * The engines a worker reported (info.engines, in its order) with what each can do (info.can, or the known defaults
 * for workers that do not say). A worker that reports no `engines` at all predates them and runs Claude Code.
 */
export function workerEngines(info = {}) {
  const ids = info && "engines" in info ? csv(info.engines) : ["claude"];
  return ids.map((id) => ({ id, can: info?.can ? csv(info.can[id]) : DEFAULT_CAN[id] || [], models: csv(info?.models?.[id]) }));
}

/**
 * The engine a job runs on with these engines: the one it names, else the worker owner's default for its kind
 * (`defaults`, the worker's info.defaults) when that one can do it, else the first that can do what it asks.
 */
export function pickEngine(engines, job, defaults = null) {
  const want = needs(job);
  const fits = (e) => want.every((w) => e.can.includes(w));
  if (job.engine) return engines.find((e) => e.id === job.engine && fits(e))?.id || "";
  const preferred = defaults && typeof defaults === "object" ? engines.find((e) => e.id === defaults[kindOf(job)] && fits(e)) : null;
  return preferred?.id || engines.find(fits)?.id || "";
}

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
  /** Optional: removes jobs created before `before` (ms) and expired link codes. */
  async prune(before) { for (const [id, j] of this.j) if (j.createdAt < before) this.j.delete(id); for (const [h, c] of this.codes) if (c.expiresAt < now()) this.codes.delete(h); }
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
  async prune(before) {
    const db = await this.open();
    db.prepare("DELETE FROM hdw_jobs WHERE json_extract(data, '$.createdAt') < ?").run(before);
    db.prepare("DELETE FROM hdw_codes WHERE json_extract(data, '$.expiresAt') < ?").run(now());
  }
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
   * hashToken: how tokens and link codes are hashed before they reach the store (default SHA-256, base64url); an app
   * that already keeps hashes another way passes its own so connected computers keep working.
   * onlineMs: a computer seen within this long counts as online. limitPauseMs: how long a computer that hit its
   * plan's limit gets no work when it does not say until when (a reset time it gives is used, up to 8 days).
   */
  constructor({ name, linkUrl, secret, store, lang = "en", heartbeatMs = 2 * MIN, hashToken, onlineMs = 30_000, limitPauseMs = 60 * MIN } = {}) {
    if (!name) throw new Error("AiWorker: name is required");
    this.name = name;
    this.linkUrl = linkUrl || "";
    this.secret = secret || b64url(randomBytes(32));
    this.store = store || new MemoryStore();
    this.texts = TEXTS[lang] || TEXTS.en;
    this.heartbeatMs = heartbeatMs;
    this.hash = hashToken || sha256;
    this.onlineMs = onlineMs;
    this.limitPauseMs = limitPauseMs;
  }

  /* --- the endpoint (PROTOCOL.md): GET answers who the app is, POST {action} does the rest --- */

  /** Handles one call to the endpoint. Resolves { status, body } (body is JSON-ready). */
  async handle({ method = "POST", body = {}, authorization = "" } = {}) {
    if (method === "GET") return { status: 200, body: { protocol: PROTOCOL, name: this.name, link: this.linkUrl } };
    if (method !== "POST") return { status: 405, body: { error: "method not allowed" } };
    try {
      if (body.action === "link") return await this.#link(body);
      const token = /^Bearer\s+(\S+)$/i.exec(authorization || "")?.[1];
      const conn = token ? await this.store.connectionByToken(this.hash(token)) : null;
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
    const saved = await this.store.takeCode(this.hash(code));
    if (!saved || saved.expiresAt < now() || sha256(verifier) !== saved.challenge) return { status: 400, body: { error: "invalid or expired code" } };
    const token = `hdw_${b64url(randomBytes(32))}`;
    await this.store.addConnection({ user: saved.user, userLabel: saved.userLabel || "", name: saved.computer || "computer", tokenHash: this.hash(token), status: "active", info: {}, seenAt: 0, limitedUntil: 0, createdAt: now() });
    return { status: 200, body: { token, name: this.name, account: saved.userLabel || "" } };
  }

  async #poll(conn, { free = 0, running = [], info: raw = {}, retry = false }) {
    const t = now();
    const info = cleanInfo(raw);
    await this.store.updateConnection(conn.id, { seenAt: t, info, name: String(info.name || conn.name).slice(0, 100) });
    const stop = [];
    for (const id of Array.isArray(running) ? running : []) {
      const job = await this.store.job(id);
      if (job && job.status === "running" && sameId(job.claimedBy, conn.id)) await this.store.updateJob(id, { beatAt: t }, "running");
      else stop.push(id);
    }
    for (const job of await this.store.runningJobs(conn.id)) {
      if (t - (job.beatAt || job.claimedAt) > this.heartbeatMs) await this.store.updateJob(job.id, { status: "failed", error: "the computer stopped answering", finishedAt: t }, "running");
    }
    // The computer's owner says the plan's limit came back early: hand work again (a job that hits it pauses anew).
    if (retry === true && conn.limitedUntil > t) { await this.store.updateConnection(conn.id, { limitedUntil: 0, limitMessage: "" }); conn = { ...conn, limitedUntil: 0 }; }
    if (conn.limitedUntil > t) return { status: "limited", limitedUntil: new Date(conn.limitedUntil).toISOString(), jobs: [], stop };
    const engines = workerEngines(info);
    const jobs = [];
    const take = Math.max(0, Math.min(8, Math.floor(Number(free)) || 0));
    for (const job of take > 0 ? await this.store.queuedJobs(conn.user, 50) : []) {
      if (jobs.length >= take) break;
      if (job.connection != null && job.connection !== "" && !sameId(job.connection, conn.id)) continue;
      const engine = pickEngine(engines, job);
      if (!engine) continue;
      // A job that names no AI nor model, on a worker that has defaults (info.defaults): the worker picks the AI, its
      // owner's default for the job's kind. Else the first AI that can do it, with the model for it (job.models) or job.model.
      const workerPicks = !job.engine && !job.model && !job.models && Boolean(info.defaults) && typeof info.defaults === "object";
      const sent = workerPicks ? "" : engine;
      const model = workerPicks ? "" : job.model || job.models?.[engine] || "";
      if (await this.store.updateJob(job.id, { status: "running", engine: sent, model, claimedBy: conn.id, claimedAt: t, beatAt: t }, "queued")) {
        jobs.push({ id: job.id, engine: sent, model, system: job.system || "", prompt: job.prompt || "", label: job.label || "", tools: job.tools || [], ...(job.maxTurns ? { maxTurns: job.maxTurns } : {}), input: Boolean(job.input) });
      }
    }
    return { status: "active", limitedUntil: null, jobs, stop };
  }

  async #mine(conn, id) { const job = await this.store.job(id); return job && job.status === "running" && sameId(job.claimedBy, conn.id) ? job : null; }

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
    const images = cleanImages(msg.images);
    const output = String(msg.output || "");
    // No error, but no answer either (no text, no picture): a failure too.
    const failed = Boolean(msg.error) || (!output.trim() && !images.length);
    const sources = (Array.isArray(msg.sources) ? msg.sources : []).filter((url) => typeof url === "string" && /^https?:\/\//.test(url)).slice(0, 40).map((url) => url.slice(0, 500));
    await this.store.updateJob(msg.id, {
      status: failed ? "failed" : "done", output: failed ? "" : output, error: failed ? String(msg.error || "the AI sent no answer").slice(0, 2000) : "", limited: Boolean(msg.limited),
      images: failed ? [] : images, sources, usage: msg.usage && typeof msg.usage === "object" ? msg.usage : {},
      engine: String(msg.engine || job.engine || "").slice(0, 30), model: String(msg.model || job.model || "").slice(0, 80), finishedAt: now(), input: null,
    }, "running");
    if (msg.limited) {
      const resets = Date.parse(msg.resetsAt || "");
      const until = resets > now() && resets < now() + 8 * 24 * 60 * MIN ? resets : now() + this.limitPauseMs;
      await this.store.updateConnection(conn.id, { limitedUntil: until, limitMessage: String(msg.error || "").slice(0, 300) });
    }
    return { ok: true };
  }

  /* --- the allow page: your login decides `user`; it must be signed in --- */

  #sign(...parts) { return createHmac("sha256", this.secret).update(parts.join("\n")).digest("base64url"); }

  /**
   * The "allow this computer" page. method/query/form: the request; user: the signed-in user's id (empty: not
   * signed in, send them to sign in first); userLabel: what to show (email, name). Resolves { status, headers, body }.
   */
  /**
   * For an app that draws its own allow page: the request the worker opened it with ({ name, challenge, state,
   * callback }), or null when it is not a valid one (callback only on 127.0.0.1 / localhost, PKCE challenge).
   */
  parseLinkRequest(query = {}) {
    const one = (k) => (typeof query[k] === "string" ? query[k] : "");
    const callback = one("callback"), challenge = one("challenge"), state = one("state");
    if (!CALLBACK.test(callback) || !/^[\w-]{20,100}$/.test(challenge) || !state || state.length > 200) return null;
    return { name: one("name").replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 100) || "computer", challenge, state, callback };
  }

  /**
   * For an app that draws its own allow page: the signed-in `user` said allow (or not) to `request` (from
   * parseLinkRequest, checked by your page). Resolves the address to send the browser back to, with a one-time code
   * (10 minutes) the worker trades for its token.
   */
  async allowLink({ user, userLabel = "", request, decision = "allow" }) {
    if (!user) throw new Error("allowLink: user is required");
    const req = request && this.parseLinkRequest(request);
    if (!req) throw new Error("allowLink: not a valid link request");
    const back = new URL(req.callback);
    back.searchParams.set("state", req.state);
    if (decision === "allow") {
      const code = b64url(randomBytes(32));
      await this.store.saveCode(this.hash(code), { user: String(user), userLabel, challenge: req.challenge, computer: req.name, expiresAt: now() + 10 * MIN });
      back.searchParams.set("code", code);
    } else back.searchParams.set("error", "denied");
    return back.toString();
  }

  async linkPage({ method = "GET", query = {}, form = {}, user, userLabel = "" } = {}) {
    const p = method === "POST" ? form : query;
    const { name = "", challenge = "", state = "", callback = "" } = p;
    const html = (status, inner) => ({ status, headers: PAGE_HEADERS, body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(this.texts.title)}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px">${inner}</body>` });
    if (!user) return html(401, `<p>${esc(this.texts.signin)}</p>`);
    if (!this.parseLinkRequest(p)) return html(400, `<p>${esc(this.texts.bad)}</p>`);
    const sig = this.#sign(user, name, challenge, state, callback);
    if (method !== "POST") {
      const hidden = Object.entries({ name, challenge, state, callback, sig }).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join("");
      return html(200, `<h2>${esc(this.texts.title)}</h2><p>${this.texts.ask(esc(name || "?"), esc(this.name), esc(userLabel || user))}</p>
        <form method="post">${hidden}<button name="decision" value="allow" style="font:inherit;padding:8px 18px">${esc(this.texts.allow)}</button>
        <button name="decision" value="deny" style="font:inherit;padding:8px 18px;margin-left:8px">${esc(this.texts.deny)}</button></form>`);
    }
    const given = Buffer.from(String(form.sig || ""));
    if (given.length !== Buffer.from(sig).length || !timingSafeEqual(given, Buffer.from(sig))) return html(400, `<p>${esc(this.texts.bad)}</p>`);
    const location = await this.allowLink({ user, userLabel, request: p, decision: form.decision === "allow" ? "allow" : "deny" });
    return { status: 302, headers: { ...PAGE_HEADERS, Location: location }, body: "" };
  }

  /* --- keys, computers --- */

  /** A key for a computer without a browser: paste it in the worker ("เพิ่มระบบ"). endpoint: your endpoint's full URL. */
  async createKey(user, { endpoint, userLabel = "", computer = "key" } = {}) {
    if (!endpoint) throw new Error("createKey: endpoint is required");
    const token = `hdw_${b64url(randomBytes(32))}`;
    await this.store.addConnection({ user: String(user), userLabel, name: computer, tokenHash: this.hash(token), status: "active", info: {}, seenAt: 0, limitedUntil: 0, createdAt: now() });
    return `hdw1.${b64url(JSON.stringify({ u: endpoint, t: token, n: this.name }))}`;
  }

  /**
   * The user's computers: { id, name, online (seen within onlineMs, plus its own interval: a computer set to ask
   * hourly stays online an hour), pollSeconds (how often it asks for work, info.poll; 0 = not said), nextPollAt
   * (when it should ask next, ms; a job submitted now starts by then), limited (over its plan's limit until
   * limitedUntil), engines (ids), can ({ engine: ["web", "input", "image"] }), models, info, status, seenAt }.
   */
  async computers(user) {
    return (await this.store.connections(user)).map(({ tokenHash: _t, ...c }) => {
      const engines = workerEngines(c.info || {});
      const pollSeconds = Math.max(0, Math.min(86_400, Number(c.info?.poll) || 0));
      return {
        ...c, online: c.status === "active" && now() - (c.seenAt || 0) < this.onlineMs + pollSeconds * 1000, limited: (c.limitedUntil || 0) > now(),
        pollSeconds, nextPollAt: (c.seenAt || 0) + pollSeconds * 1000,
        engines: engines.map((e) => e.id), can: Object.fromEntries(engines.map((e) => [e.id, e.can])), models: Object.fromEntries(engines.map((e) => [e.id, e.models])),
      };
    });
  }

  /**
   * The user's computer that would take `job` now (online, not over its plan's limit, with an engine that can do it;
   * job.computer = that one only), most recently seen first, or null: then a job would wait for nothing.
   */
  async ready(user, job = {}) {
    const list = (await this.computers(user)).filter((c) => c.online && !c.limited && (job.computer == null || sameId(c.id, job.computer)));
    list.sort((a, b) => (b.seenAt || 0) - (a.seenAt || 0));
    for (const c of list) {
      const engine = pickEngine(workerEngines(c.info || {}), job, c.info?.defaults);
      if (engine) return { ...c, engine };
    }
    return null;
  }

  /** Stops a computer: its next call gets 401. */
  async revoke(user, id) { const c = await this.store.connection(id); if (c && c.user === String(user)) await this.store.updateConnection(id, { status: "revoked" }); }

  /* --- running AI work --- */

  /**
   * Queues a job for one of the user's computers. Resolves its id. job: { user, prompt, system, kind ("text", the
   * default, "image" or "video": what to make), engine (left out: the computer owner's default AI for the kind), model, models ({ engine: model }: with no engine named, the model for whichever engine takes it), tools
   * (["web"], ["image"] to create pictures), images ([{ data: base64 or Buffer, mediaType }]), input (Claude content
   * blocks, instead of images), label, maxTurns, computer (one computer's id only) }.
   */
  async submit(job) {
    if (!job?.user) throw new Error("submit: user is required");
    const images = (job.images || []).map((img) => ({ type: img.mediaType === "application/pdf" ? "document" : "image", source: { type: "base64", media_type: img.mediaType || "image/png", data: Buffer.isBuffer(img.data) ? img.data.toString("base64") : String(img.data) } }));
    const input = [...(job.input || []), ...images];
    return this.store.addJob({
      user: String(job.user), connection: job.computer ?? null, engine: job.engine || "", model: job.model || "", models: job.models && typeof job.models === "object" ? job.models : null, system: job.system || "", prompt: job.prompt || "",
      tools: toolsOf(job), maxTurns: job.maxTurns || 0, label: String(job.label || "").slice(0, 120), input: input.length ? input : null,
      status: "queued", output: "", images: [], sources: [], usage: {}, error: "", createdAt: now(), claimedBy: null,
    });
  }

  /** A job as it is now: { id, status: queued | running | done | failed | expired | cancelled, output (so far), images, … }. */
  async job(id) { const j = await this.store.job(id); if (j) delete j.input; return j; }

  async cancel(id) { for (const s of ["queued", "running"]) if (await this.store.updateJob(id, { status: "cancelled", finishedAt: now() }, s)) return true; return false; }

  /**
   * Follows a queued job: yields { type: "text", text (new since the last), output (so far) } as it is written and
   * { type: "waiting", status } otherwise, then { type: "done", ...result } once. Throws an AiWorkerError: "no_worker"
   * when no computer took it within `wait` ms (and keepWaiting(job) did not say to go on, up to maxWait), "failed",
   * "limited", "timeout" (runTimeout after a computer took it, or timeout in all), "cancelled" (signal, or cancel()).
   * Stopping early (break, an error, the signal) cancels the job, so no computer keeps working on it.
   */
  async *follow(id, { wait = 30_000, maxWait = wait, keepWaiting, timeout = 20 * MIN, runTimeout = timeout, every = 400, signal } = {}) {
    const started = now();
    let shown = "";
    let finished = false;
    try {
      for (;;) {
        if (signal?.aborted) throw new AiWorkerError("cancelled", "cancelled");
        const j = await this.store.job(id);
        if (!j) throw new AiWorkerError("failed", "job disappeared");
        if (j.status === "running" && j.output && j.output !== shown) {
          const text = j.output.startsWith(shown) ? j.output.slice(shown.length) : j.output;
          shown = j.output;
          yield { type: "text", text, output: shown };
        } else if (j.status === "queued" || j.status === "running") yield { type: "waiting", status: j.status };
        if (j.status === "done") {
          if (j.output && j.output !== shown) yield { type: "text", text: j.output.startsWith(shown) ? j.output.slice(shown.length) : j.output, output: j.output };
          finished = true;
          // The pictures are handed over once; the job keeps no copy of them.
          if (j.images?.length) await this.store.updateJob(id, { images: [] }, "done");
          yield { type: "done", id, output: j.output, images: j.images || [], sources: j.sources || [], engine: j.engine, model: j.model, usage: j.usage || {} };
          return;
        }
        if (j.status === "failed") { finished = true; throw new AiWorkerError(j.limited ? "limited" : "failed", j.error || "failed", j); }
        if (j.status === "cancelled" || j.status === "expired") { finished = true; throw new AiWorkerError(j.status === "expired" ? "no_worker" : "cancelled", j.error || j.status, j); }
        const waited = now() - started;
        if (j.status === "queued" && waited > wait && (waited > maxWait || !keepWaiting || !(await keepWaiting(j)))) {
          if (await this.store.updateJob(id, { status: "expired", error: "no computer took the job", finishedAt: now() }, "queued")) { finished = true; throw new AiWorkerError("no_worker", "no computer took the job", j); }
          continue; // a computer took it just now
        }
        if (j.status === "running") {
          if (now() - (j.beatAt || j.claimedAt) > this.heartbeatMs && (await this.store.updateJob(id, { status: "failed", error: "the computer stopped answering", finishedAt: now() }, "running"))) { finished = true; throw new AiWorkerError("failed", "the computer stopped answering", j); }
          if (j.claimedAt && now() - j.claimedAt > runTimeout) throw new AiWorkerError("timeout", "took too long", j);
        }
        if (waited > timeout) throw new AiWorkerError("timeout", "took too long", j);
        await sleep(every, signal);
      }
    } finally {
      if (!finished) await this.cancel(id).catch(() => undefined);
    }
  }

  /** Queues a job and follows it (see follow()): for an answer to show as it is written. */
  async *stream(job, options = {}) {
    const id = await this.submit(job);
    yield* this.follow(id, options);
  }

  /**
   * Queues a job and waits for the answer. Resolves { id, output, images, sources, engine, model, usage }; rejects
   * as follow() does. onProgress(textSoFar) is called as the answer is written.
   */
  async run(job, { onProgress, ...options } = {}) {
    for await (const event of this.stream(job, options)) {
      if (event.type === "text" && onProgress) onProgress(event.output);
      if (event.type === "done") { const { type: _t, ...result } = event; return result; }
    }
    throw new AiWorkerError("failed", "no answer");
  }

  /** Removes jobs (with their prompts and answers) older than `days`, when the store can (store.prune). */
  async prune({ days = 14 } = {}) {
    if (typeof this.store.prune === "function") await this.store.prune(now() - days * 24 * 60 * MIN);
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
