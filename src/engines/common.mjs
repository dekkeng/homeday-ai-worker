import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** A .js/.mjs/.cjs entry runs with this node (also how tests swap in a fake CLI); anything else runs as is. */
export const command = (bin, args) => (/\.(c|m)?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args]);

export const run = (bin, args, options) => spawn(...command(bin, args), { windowsHide: true, ...options });
export const runSync = (bin, args, options) => spawnSync(...command(bin, args), { encoding: "utf8", windowsHide: true, timeout: 30_000, ...options });

/**
 * The first candidate that exists, else what `where`/`which` finds. An npm shim (.cmd, .ps1, or the bare sh
 * script) cannot be spawned without a shell on Windows, so it is turned into the package file it calls.
 */
export function findBin(candidates, name, fromShim) {
  for (const path of candidates.filter(Boolean)) if (existsSync(path)) return path;
  const found = spawnSync(process.platform === "win32" ? "where.exe" : "which", [name], { encoding: "utf8" });
  for (const line of (found.stdout || "").split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    if (process.platform !== "win32" || /\.exe$/i.test(line)) return line;
    const real = fromShim(join(dirname(line), "node_modules"));
    if (real && existsSync(real)) return real;
  }
  return "";
}

/** A file of a package npm installed globally, wherever npm puts them on this computer, or "". */
export function npmGlobalFile(...parts) {
  const roots = [
    process.env.APPDATA && join(process.env.APPDATA, "npm", "node_modules"),
    join(homedir(), ".local", "lib", "node_modules"),
    "/usr/local/lib/node_modules",
    "/opt/homebrew/lib/node_modules",
    "/usr/lib/node_modules",
  ];
  for (const root of roots.filter(Boolean)) if (existsSync(join(root, ...parts))) return join(root, ...parts);
  return "";
}

const lists = new Map();
/**
 * A list of model names worth reading once per installed version (`key` names the CLI and its version): only
 * names a model id can have, at most 40. An empty answer is not kept, so it is asked again at the next check.
 */
export function cachedList(key, make) {
  if (lists.has(key)) return lists.get(key);
  let list = [];
  try { list = make() || []; } catch { list = []; }
  list = [...new Set(list.map((name) => String(name ?? "").trim()).filter((name) => name && name.length <= 100 && /^[\w.:/@+-]+$/.test(name)))].slice(0, 40);
  if (list.length) lists.set(key, list);
  return list;
}

/** Reads a child's stdout line by line. */
export function onLines(stream, handle) {
  let buffer = "";
  stream.setEncoding("utf8"); // a Thai letter split between two chunks stays whole
  stream.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) { handle(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
  });
  return () => { if (buffer) handle(buffer); buffer = ""; };
}

/** The job asks for web search ("web" in the protocol; the old Claude names are taken too). */
export const wantsWeb = (job) => (Array.isArray(job.tools) ? job.tools : []).some((tool) => ["web", "WebSearch", "WebFetch"].includes(tool));

/** Removes keys that would make a CLI bill an API account instead of using the plan it is signed in with. */
export function withoutKeys(keys) {
  const env = { ...process.env };
  for (const key of keys) delete env[key];
  return env;
}
