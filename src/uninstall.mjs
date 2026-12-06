import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readConfig } from "./config.mjs";
import { HOME, ROOT } from "./paths.mjs";
import { isDev } from "./update.mjs";
import { removeOpener, stopRunning, uninstall as removeService } from "./service.mjs";

/*
 * Removes Homeday AI Worker from this computer: the running worker, starting at sign-in, the status-page entry
 * (Start menu, ~/Applications, applications menu), the homeday-ai-worker command, and (unless keepData) its data
 * folder with the connection keys and the log. The folder it was unzipped to is left for its owner to delete: the
 * program runs from it. The apps keep each key until the computer is cancelled in their "เครื่องของฉัน".
 */

const NAME = "homeday-ai-worker";

/** npm's global folder, and ~/.local where install.sh puts things when that one is not writable. */
function prefixes() {
  const found = new Set([join(homedir(), ".local")]);
  if (process.platform === "win32" && process.env.APPDATA) found.add(join(process.env.APPDATA, "npm"));
  const npm = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["prefix", "-g"], { encoding: "utf8", shell: process.platform === "win32", timeout: 20_000 });
  if (npm.status === 0 && npm.stdout.trim()) found.add(npm.stdout.trim());
  return [...found];
}

const lexists = (path) => { try { lstatSync(path); return true; } catch { return false; } };

/** This package as npm installed it under one prefix: a link to a folder, or a copy, named homeday-ai-worker. */
function isOurs(dir) {
  try {
    if (lstatSync(dir).isSymbolicLink()) return true;
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name === NAME;
  } catch {
    return false;
  }
}

/** Removes a link without touching what it points to; a real folder with its contents. */
function remove(path) {
  if (lstatSync(path).isSymbolicLink()) {
    try { unlinkSync(path); } catch { rmSync(path, { force: true }); }
  } else {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** The homeday-ai-worker command (npm install -g of this folder). Returns what it removed. */
export function removeCommand({ roots = prefixes() } = {}) {
  const removed = [];
  for (const prefix of roots) {
    const win = process.platform === "win32";
    const pkg = join(prefix, ...(win ? ["node_modules"] : ["lib", "node_modules"]), NAME);
    if (!lexists(pkg) || !isOurs(pkg)) continue;
    remove(pkg);
    removed.push(pkg);
    const bin = win ? prefix : join(prefix, "bin");
    for (const file of win ? [NAME, `${NAME}.cmd`, `${NAME}.ps1`] : [NAME]) {
      const path = join(bin, file);
      if (lexists(path)) { rmSync(path, { force: true }); removed.push(path); }
    }
  }
  return removed;
}

/**
 * Everything above. self: called by the running worker (its status page), which ends itself afterwards; anything
 * else stops the running worker first. Returns the lines to show.
 */
export async function uninstallAll({ keepData = false, self = false, home = HOME, roots } = {}) {
  const apps = readConfig().connections.filter((c) => c.token).map((c) => c.name);
  // the service manager ends its own worker (so it does not start it again); a worker removing itself cannot be
  // ended halfway: it unregisters, and forgetService() as it exits (ui.mjs)
  await removeService({ stop: !self });
  if (!self) await stopRunning();
  removeOpener();
  const command = removeCommand(roots ? { roots } : {});
  if (!keepData) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const lines = [
    "ถอน Homeday AI Worker ออกจากเครื่องนี้แล้ว: ไม่เปิดเองตอนล็อกอิน" + (command.length ? " • ลบคำสั่ง homeday-ai-worker" : "")
      + (keepData ? ` • เก็บการเชื่อมต่อไว้ที่ ${home}` : ` • ลบข้อมูลและการเชื่อมต่อ (${home})`),
  ];
  if (!keepData && existsSync(home)) lines.push(`ลบ ${home} ไม่หมด (มีไฟล์ที่ยังเปิดอยู่): ลบเองได้`);
  if (apps.length && !keepData) lines.push(`ในระบบ (${apps.join(", ")}) ให้กดยกเลิกเครื่องนี้ในหน้า “เครื่องของฉัน” ด้วย คีย์เดิมจะได้ใช้ไม่ได้อีก`);
  if (!isDev(ROOT)) lines.push(`ลบโฟลเดอร์โปรแกรมได้เลย: ${ROOT}`);
  return lines;
}
