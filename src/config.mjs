import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CONFIG, ensureHome } from "./paths.mjs";
import { host } from "./log.mjs";

/*
 * config.json:
 *   { "connections": [{ "url", "token", "name", "enabled", "addedAt" }], "concurrency": 1–4, "paused": false,
 *     "autoUpdate": true, "autoConnect": true (both when left out) }
 * A connection without a token is an app listed but not connected yet (the defaults below on a new computer):
 * "เชื่อมต่อ" signs in through the browser and fills the token in. Read again every round by the running worker,
 * so changes from the status page or the command line take effect without a restart.
 */

/** The apps a new computer lists, ready to connect. Each can be removed, and others added. */
export const DEFAULT_APPS = [
  { url: "https://my.homeday.co.th/api/ai-worker", name: "My Homeday" },
  { url: "https://content-os.homeday.co.th/api/ai-worker", name: "Content OS" },
];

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
  if ("concurrency" in patch) next.concurrency = Math.max(1, Math.min(4, Math.floor(Number(patch.concurrency)) || 2));
  saveConfig(next);
  return next;
}

export const concurrencyOf = (config) => Math.max(1, Math.min(4, Number(process.env.HOMEDAY_AI_WORKER_CONCURRENCY || config.concurrency) || 2));
