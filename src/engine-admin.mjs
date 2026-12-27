import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { command } from "./engines/common.mjs";
import { ENGINES } from "./engines/index.mjs";
import { log } from "./log.mjs";

/*
 * Installing and updating the AIs themselves (not the worker): the npm package of each, or its own updater when it
 * was installed another way, and the latest version there is, to show "มีเวอร์ชันใหม่" on the status page.
 * Runs in the background (no terminal to watch), one at a time per engine.
 */

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const latest = new Map();
let checkedAt = 0;
/** id → "installing" | "updating" while it runs. */
export const busy = new Map();

/** Runs a command, resolves { ok, out } (never rejects). npm on Windows is a .cmd, which needs a shell. */
function exec(file, args, { timeout = 10 * 60_000 } = {}) {
  return new Promise((resolve) => {
    const shell = process.platform === "win32" && /\.cmd$/i.test(file);
    const child = spawn(file, args, { shell, windowsHide: true, env: { ...process.env, npm_config_fund: "false", npm_config_audit: "false" } });
    let out = "";
    child.stdout?.on("data", (d) => { out = (out + d).slice(-6000); });
    child.stderr?.on("data", (d) => { out = (out + d).slice(-6000); });
    const timer = setTimeout(() => child.kill(), timeout);
    child.on("error", (error) => { clearTimeout(timer); resolve({ ok: false, out: error.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, out }); });
  });
}

/** The newest version of each engine (npm registry; Ollama from its GitHub releases), checked at most every 6 hours. */
export async function checkLatest({ force = false } = {}) {
  if (!force && Date.now() - checkedAt < 6 * 60 * 60_000) return latest;
  checkedAt = Date.now();
  await Promise.all(Object.entries(ENGINES).map(async ([id, engine]) => {
    try {
      if (engine.PACKAGE) {
        const { ok, out } = await exec(npm, ["view", engine.PACKAGE, "version"], { timeout: 30_000 });
        if (ok && /^\d+\.\d+/.test(out.trim())) latest.set(id, out.trim());
      } else if (id === "ollama") {
        const res = await fetch("https://api.github.com/repos/ollama/ollama/releases/latest", { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
        if (res.ok) latest.set(id, String((await res.json()).tag_name || "").replace(/^v/, ""));
      }
    } catch { /* offline: no news */ }
  }));
  return latest;
}

export const latestOf = (id) => latest.get(id) || "";

/** a newer than b ("1.2.10" > "1.2.9"); text after the numbers is ignored. */
export function newer(a, b) {
  const parse = (v) => String(v || "").replace(/^v/, "").split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Whether installing or updating this engine is done from here (else: its download page opens). */
export const runsItself = (engine, updating) => Boolean(engine.PACKAGE || (updating ? engine.SELF_UPDATE : engine.INSTALL));

/** npm install -g, else (no permission to npm's global folder, macOS / Linux) into ~/.local like install.sh. */
async function npmInstall(pkg) {
  const first = await exec(npm, ["install", "-g", `${pkg}@latest`]);
  if (first.ok || process.platform === "win32" || !/EACCES|permission/i.test(first.out)) return first;
  return exec(npm, ["install", "-g", "--prefix", join(homedir(), ".local"), `${pkg}@latest`]);
}

/**
 * Installs (found = "") or updates an engine. Resolves a line to show. One that is not on npm uses its own installer
 * and updater (Antigravity); without those (Ollama, a desktop app that updates itself) its download page is the answer.
 */
export async function installOrUpdate(id, { bin = "", open } = {}) {
  const engine = ENGINES[id];
  if (!engine) throw new Error("ไม่รู้จัก AI ตัวนี้");
  if (busy.has(id)) return `${engine.LABEL}: กำลังทำอยู่`;
  const updating = Boolean(bin);
  if (!runsItself(engine, updating)) {
    open?.(engine.DOWNLOAD);
    return `${engine.LABEL}: เปิดหน้าดาวน์โหลดแล้ว ติดตั้งแล้วกด “ตรวจใหม่” (แอปอัปเดตตัวเองได้)`;
  }
  busy.set(id, updating ? "updating" : "installing");
  try {
    // installed by its own installer (not npm): its own updater
    const own = updating && !/node_modules/i.test(bin) && engine.SELF_UPDATE;
    const byHand = engine.PACKAGE ? `หรือรันเอง: npm install -g ${engine.PACKAGE}@latest` : `หรือติดตั้งเองจาก ${engine.DOWNLOAD}`;
    log(`${updating ? "อัปเดต" : "ติดตั้ง"} ${engine.LABEL}…`);
    const { ok, out } = own ? await exec(...command(bin, engine.SELF_UPDATE)) : engine.PACKAGE ? await npmInstall(engine.PACKAGE) : await exec(...engine.INSTALL);
    const tail = out.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ").slice(0, 300);
    log(`${updating ? "อัปเดต" : "ติดตั้ง"} ${engine.LABEL}: ${ok ? "สำเร็จ" : `ไม่สำเร็จ ${tail}`}`);
    if (!ok) throw new Error(`${updating ? "อัปเดต" : "ติดตั้ง"} ${engine.LABEL} ไม่สำเร็จ: ${tail || "ดูบันทึก"} (${byHand})`);
    return `${updating ? "อัปเดต" : "ติดตั้ง"} ${engine.LABEL} แล้ว${updating ? "" : ": กด “ล็อกอิน” ต่อ"}`;
  } finally {
    busy.delete(id);
  }
}
