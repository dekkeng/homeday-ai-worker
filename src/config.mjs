import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CONFIG, ensureHome } from "./paths.mjs";
import { host } from "./log.mjs";

/*
 * config.json:
 *   { "connections": [{ "url", "token", "name", "enabled", "addedAt" }], "concurrency": 1–4, "paused": false,
 *     "autoUpdate": true, "autoConnect": true (both when left out),
 *     "engines": ["claude", "codex", …] (the AIs this computer may use; every one found when left out),
 *     "models": { "<engine>": { "text": "sonnet", "image": "opus" } } (the model a job gets when its app asks for the
 *     default one: "image" for jobs that make or send pictures, "text" for the rest; empty = the AI's own default) }
 * A connection without a token is an app listed but not connected yet: "เชื่อมต่อ" signs in through the browser and
 * fills the token in. A new computer lists no app; its owner adds the ones they use. Read again every round by the running worker,
 * so changes from the status page or the command line take effect without a restart.
 */

/** The apps a new computer lists: none (HOMEDAY_AI_WORKER_APPS, "url|name,url|name", lists some for a company's own setup). */
export const DEFAULT_APPS = String(process.env.HOMEDAY_AI_WORKER_APPS || "").split(",").map((item) => item.trim()).filter(Boolean)
  .map((item) => { const [url, name] = item.split("|"); return { url: url.trim(), name: (name || "").trim() }; });

const clean = (c) => ({
  url: String(c.url),
  token: typeof c.token === "string" ? c.token : "",
  name: String(c.name || host(c.url)).slice(0, 80),
  enabled: c.enabled !== false,
  addedAt: c.addedAt || new Date().toISOString(),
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
  if ("autoUpdate" in patch) next.autoUpdate = Boolean(patch.autoUpdate);
  if ("engines" in patch) next.engines = [...new Set((Array.isArray(patch.engines) ? patch.engines : String(patch.engines).split(",")).map((e) => String(e).trim()).filter(Boolean))];
  if ("model" in patch) {
    const { engine, kind, value } = patch.model;
    if (!/^[a-z]+$/.test(String(engine)) || !["text", "image"].includes(kind)) throw new Error("ตั้งโมเดลไม่ได้: AI หรือประเภทงานไม่ถูกต้อง");
    const name = cleanModel(value);
    const models = { ...modelsOf(next) };
    const set = { ...(models[engine] || {}) };
    if (name) set[kind] = name; else delete set[kind];
    if (Object.keys(set).length) models[engine] = set; else delete models[engine];
    next.models = models;
  }
  if ("concurrency" in patch) next.concurrency = Math.max(1, Math.min(4, Math.floor(Number(patch.concurrency)) || 2));
  saveConfig(next);
  return next;
}

/** The AIs this computer may use (src/engines), or null: every one found. */
export const enginesOf = (config) => (Array.isArray(config.engines) ? config.engines : null);

/** The default models set on this computer: { engine: { text, image } }. */
export const modelsOf = (config) => (config.models && typeof config.models === "object" && !Array.isArray(config.models) ? config.models : {});

/** A job's model that means "the default": none, "default" or "any". */
export const isDefaultModel = (model) => ["", "default", "any"].includes(String(model ?? "").trim().toLowerCase());

/** A model name as typed in the settings, or "" for the AI's own default; throws on anything that is not a model id. */
export function cleanModel(value) {
  const name = String(value ?? "").trim();
  if (isDefaultModel(name)) return "";
  if (name.length > 100 || !/^[\w.:/@+-]+$/.test(name)) throw new Error(`ชื่อโมเดลไม่ถูกต้อง: ${name.slice(0, 40)}`);
  return name;
}

/**
 * The model a job runs on: the one its app named, else the default this computer set for the engine (the picture
 * one for a job that makes or sends pictures, falling back to the text one), else "" (the AI's own default).
 */
export function pickModel(config, engine, job, picture) {
  if (!isDefaultModel(job.model)) return String(job.model).trim();
  const set = modelsOf(config)[engine] || {};
  return (picture && set.image) || set.text || "";
}

export const concurrencyOf = (config) => Math.max(1, Math.min(4, Number(process.env.HOMEDAY_AI_WORKER_CONCURRENCY || config.concurrency) || 2));
