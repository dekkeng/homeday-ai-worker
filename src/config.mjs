import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CONFIG, ensureHome } from "./paths.mjs";
import { host } from "./log.mjs";

/*
 * config.json:
 *   { "connections": [{ "url", "token", "name", "enabled", "addedAt", "pollSeconds" (how often to ask that app for work, 10 when left out) }], "concurrency": 1–4, "paused": false,
 *     "autoUpdate": true, "autoConnect": true (both when left out), "landsmaps": true (takes deed lookups, off when left out),
 *     "engines": ["claude", "codex", …] (the AIs this computer may use; every one found when left out),
 *     "defaults": { "text": { "engine": "claude", "model": "opus" }, "image": { … }, "video": { … } } (the AI and model a
 *     job of that kind runs on when its app names no AI; none set = the first AI ready for it) }
 * A connection without a token is an app listed but not connected yet: "เชื่อมต่อ" signs in through the browser and
 * fills the token in. A new computer lists no app; its owner adds the ones they use. Read again every round by the running worker,
 * so changes from the status page or the command line take effect without a restart.
 */

/** The apps a new computer lists: none (HOMEDAY_AI_WORKER_APPS, "url|name,url|name", lists some for a company's own setup). */
export const DEFAULT_APPS = String(process.env.HOMEDAY_AI_WORKER_APPS || "").split(",").map((item) => item.trim()).filter(Boolean)
  .map((item) => { const [url, name] = item.split("|"); return { url: url.trim(), name: (name || "").trim() }; });

/** How often the worker asks an app for work when it has none of that app's running: 10 s unless set (5 s to a day). */
export const DEFAULT_POLL_SECONDS = 10;
export const MIN_POLL_SECONDS = 5;
export const MAX_POLL_SECONDS = 86_400;
export const pollSecondsOf = (c) => {
  const n = Math.round(Number(c?.pollSeconds));
  return Number.isFinite(n) && n > 0 ? Math.max(MIN_POLL_SECONDS, Math.min(MAX_POLL_SECONDS, n)) : DEFAULT_POLL_SECONDS;
};

/** "10", "45s", "5m", "1h", "1d" → seconds (5 s to a day), or null when it is not one. */
export function parseInterval(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|วิ|m|min|นาที|h|hr|ชม|ชั่วโมง|d|day|วัน)?\s*$/i.exec(String(text ?? ""));
  if (!m) return null;
  const unit = (m[2] || "s").toLowerCase();
  const seconds = Number(m[1]) * (/^(m|min|นาที)$/.test(unit) ? 60 : /^(h|hr|ชม|ชั่วโมง)$/.test(unit) ? 3600 : /^(d|day|วัน)$/.test(unit) ? 86_400 : 1);
  return seconds >= MIN_POLL_SECONDS && seconds <= MAX_POLL_SECONDS ? Math.round(seconds) : null;
}

/** An interval for people: "10 วิ", "5 นาที", "1 ชั่วโมง", "วันละครั้ง". */
export function intervalText(seconds) {
  if (seconds >= 86_400 && seconds % 86_400 === 0) return seconds === 86_400 ? "วันละครั้ง" : `${seconds / 86_400} วัน`;
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} ชั่วโมง`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} นาที`;
  return `${seconds} วิ`;
}

const clean = (c) => ({
  url: String(c.url),
  token: typeof c.token === "string" ? c.token : "",
  name: String(c.name || host(c.url)).slice(0, 80),
  enabled: c.enabled !== false,
  addedAt: c.addedAt || new Date().toISOString(),
  ...(c.pollSeconds != null && pollSecondsOf(c) !== DEFAULT_POLL_SECONDS ? { pollSeconds: pollSecondsOf(c) } : {}),
});

export function readConfig() {
  if (!existsSync(CONFIG)) return { connections: DEFAULT_APPS.map(clean), concurrency: 2, paused: false, fresh: true };
  try {
    const data = JSON.parse(readFileSync(CONFIG, "utf8"));
    return { ...data, paused: Boolean(data.paused), connections: Array.isArray(data.connections) ? data.connections.filter((c) => c?.url).map(clean) : [] };
  } catch {
    return { connections: [], concurrency: 2, paused: false };
  }
}

export function saveConfig(config) {
  ensureHome();
  const { fresh: _fresh, ...rest } = config;
  writeFileSync(CONFIG, JSON.stringify(rest, null, 2), { mode: 0o600 });
}

/** Writes the defaults on a computer's first run, so removing one sticks. */
export function ensureConfig() {
  const config = readConfig();
  if (config.fresh) saveConfig(config);
  return config;
}

/** Connections the worker asks for work now: connected, switched on, and the worker not paused. */
/** Whether the worker opens the allow page of every app not connected yet when it starts (ui.mjs startAutoConnect). */
export const autoConnects = (config) => config.autoConnect !== false;

export const workingConnections = (config) => (config.paused ? [] : config.connections.filter((c) => c.token && c.enabled));

/** Adds a connection, or gives the one to the same endpoint its new token (keeping its place). */
export function addConnection({ url, token, name }) {
  const config = readConfig();
  const at = config.connections.findIndex((c) => c.url === url);
  const entry = clean({ ...(at >= 0 ? config.connections[at] : {}), url, token: token || "", name: name || config.connections[at]?.name, enabled: true, addedAt: new Date().toISOString() });
  const connections = [...config.connections];
  if (at >= 0) connections[at] = entry;
  else connections.push(entry);
  saveConfig({ ...config, connections });
  return { entry, replaced: at >= 0 };
}

export function updateConnection(url, patch) {
  const config = readConfig();
  saveConfig({ ...config, connections: config.connections.map((c) => (c.url === url ? clean({ ...c, ...patch, url }) : c)) });
}

/** Removes by number (from `list`, 1-based), name or address. */
export function removeConnection(which) {
  const config = readConfig();
  const n = Number(which);
  const target = Number.isInteger(n) && n >= 1 ? config.connections[n - 1] : config.connections.find((c) => c.name === which || c.url === which || host(c.url) === which);
  if (!target) return null;
  saveConfig({ ...config, connections: config.connections.filter((c) => c !== target) });
  return target;
}

export function setSettings(patch) {
  const next = { ...readConfig() };
  if ("paused" in patch) next.paused = Boolean(patch.paused);
  if ("autoConnect" in patch) next.autoConnect = Boolean(patch.autoConnect);
  if ("landsmaps" in patch) next.landsmaps = Boolean(patch.landsmaps);
  if ("autoUpdate" in patch) next.autoUpdate = Boolean(patch.autoUpdate);
  if ("engines" in patch) next.engines = [...new Set((Array.isArray(patch.engines) ? patch.engines : String(patch.engines).split(",")).map((e) => String(e).trim()).filter(Boolean))];
  if ("default" in patch) {
    const { kind, engine = "", model = "" } = patch.default || {};
    if (!KINDS.includes(kind) || !/^[a-z]*$/.test(String(engine))) throw new Error("ตั้งค่าเริ่มต้นไม่ได้: ประเภทงานหรือ AI ไม่ถูกต้อง");
    const defaults = { ...(next.defaults && typeof next.defaults === "object" ? next.defaults : {}) };
    if (engine) defaults[kind] = { engine, model: cleanModel(model) }; else delete defaults[kind];
    next.defaults = defaults;
  }
  delete next.models; // per-AI defaults of 1.2.0–1.2.1, replaced by `defaults`
  if ("concurrency" in patch) next.concurrency = Math.max(1, Math.min(4, Math.floor(Number(patch.concurrency)) || 2));
  saveConfig(next);
  return next;
}

/** The AIs this computer may use (src/engines), or null: every one found. */
export const enginesOf = (config) => (Array.isArray(config.engines) ? config.engines : null);

/** A job's model that means "the default": none, "default" or "any". */
export const isDefaultModel = (model) => ["", "default", "any"].includes(String(model ?? "").trim().toLowerCase());

/** A model name as typed in the settings, or "" for the AI's own default; throws on anything that is not a model id. */
export function cleanModel(value) {
  const name = String(value ?? "").trim();
  if (isDefaultModel(name)) return "";
  if (name.length > 100 || !/^[\w.:/@+-]+$/.test(name)) throw new Error(`ชื่อโมเดลไม่ถูกต้อง: ${name.slice(0, 40)}`);
  return name;
}

/** The kinds of job a default AI can be set for. */
export const KINDS = ["text", "image", "video"];

/** A job's kind: "video" or "image" when its tools ask to make one, else "text" (reading pictures is a text job). */
export function kindOf(job) {
  const tools = Array.isArray(job.tools) ? job.tools : [];
  return tools.includes("video") ? "video" : tools.includes("image") ? "image" : "text";
}

/** What a job needs its AI to be able to do (engine CAN): "web", "input" (pictures/PDFs in), "image", "video". */
export function needsOf(job) {
  const tools = Array.isArray(job.tools) ? job.tools : [];
  return [...new Set([...tools.filter((t) => ["web", "image", "video"].includes(t)), ...(job.input ? ["input"] : [])])];
}

/** The default AI and model set for each kind of job: { text: { engine, model }, image, video } ("" = not set). */
export function defaultsOf(config) {
  const set = config.defaults && typeof config.defaults === "object" ? config.defaults : {};
  return Object.fromEntries(KINDS.map((kind) => [kind, { engine: String(set[kind]?.engine || ""), model: String(set[kind]?.model || "") }]));
}

/**
 * The AI and model a job runs on (`engines` as detect() gives them, in order). A job that names its AI runs on it with
 * the model it names (none: that AI's own default). A job that names none runs on the default set for its kind when
 * that AI is ready and can do what the job asks, else on the first ready AI that can; the model is the job's, else
 * the default's. `from`: "job", "default", "first" (`skipped` = the default that could not take it) or "none".
 */
export function chooseEngine(config, job, engines) {
  const model = isDefaultModel(job.model) ? "" : String(job.model).trim();
  const kind = kindOf(job);
  if (job.engine) return { engine: String(job.engine), model, kind, from: "job", skipped: "" };
  const want = needsOf(job);
  const fits = (id) => Boolean(engines[id]?.ready) && want.every((w) => (engines[id].can || []).includes(w));
  const set = defaultsOf(config)[kind];
  if (set.engine && fits(set.engine)) return { engine: set.engine, model: model || set.model, kind, from: "default", skipped: "" };
  const first = Object.keys(engines).find(fits);
  return { engine: first || set.engine || "claude", model, kind, from: first ? "first" : "none", skipped: set.engine };
}

export const concurrencyOf = (config) => Math.max(1, Math.min(4, Number(process.env.HOMEDAY_AI_WORKER_CONCURRENCY || config.concurrency) || 2));
