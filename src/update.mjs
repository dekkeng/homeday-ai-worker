import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "./config.mjs";
import { log } from "./log.mjs";
import { BIN, HOME, ROOT, VERSION, ensureHome } from "./paths.mjs";

/*
 * Updates itself from the GitHub releases of dekkeng/homeday-ai-worker-releases: a public repo that holds only the
 * release files (this one can stay private). Each release carries homeday-ai-worker.tar.gz (this, for updates) and
 * homeday-ai-worker.zip (for people, the apps' "ดาวน์โหลด"), both made by `npm run release`. Every few hours the running worker asks for the latest
 * release; when it is newer (and auto-update is on, the default) the worker takes no new jobs, waits for the running
 * ones to finish, downloads the release, checks that it is this package at that version and that it starts, puts
 * its files in place of this folder's (keeping a copy to put back if that fails), and starts again on the new code.
 * A folder that is a git checkout (a developer's) is never overwritten. A release is made by raising "version" in
 * package.json, committing, pushing, and `npm run release` (scripts/release.mjs, README "สำหรับนักพัฒนา").
 */

export const RELEASES = process.env.HOMEDAY_AI_WORKER_UPDATE_URL || "https://api.github.com/repos/dekkeng/homeday-ai-worker-releases/releases/latest";
/** The release file an update downloads. */
export const ASSET = "homeday-ai-worker.tar.gz";
const CHECK_MS = 6 * 3600_000;
const RETRY_MS = 3600_000;
const FIRST_CHECK_MS = 60_000;
const MAX_BYTES = 25 * 1024 * 1024;
const STAGE = join(HOME, "update");
const HEADERS = { "User-Agent": "homeday-ai-worker", Accept: "application/vnd.github+json" };

const parts = (v) => String(v).replace(/^v/i, "").split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
/** Whether version a is later than b ("1.0.10" > "1.0.9"). */
export function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** A developer's folder (a git checkout): checked, never overwritten. */
export const isDev = (root = ROOT) => existsSync(join(root, ".git"));

function safe(url) {
  const u = new URL(url);
  if (u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))) return u.href;
  throw new Error(`ที่อยู่อัปเดตต้องเป็น https: ${u.href}`);
}

/** The latest release: { version, tarball, notes, page }. */
export async function latestRelease({ url = RELEASES } = {}) {
  const response = await fetch(safe(url), { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  if (response.status === 404) throw new Error("ยังไม่มี release ให้อัปเดต");
  if (!response.ok) throw new Error(`ตรวจอัปเดตไม่ได้ (GitHub ตอบ ${response.status})`);
  const data = await response.json();
  const version = String(data.tag_name || "").replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`release ${data.tag_name || "?"} ไม่ใช่เวอร์ชันที่อ่านได้`);
  const asset = (Array.isArray(data.assets) ? data.assets : []).find((a) => a?.name === ASSET && a.browser_download_url);
  if (!asset) throw new Error(`release ${data.tag_name} ไม่มีไฟล์ ${ASSET}`);
  return { version, tarball: safe(asset.browser_download_url), notes: String(data.body || "").slice(0, 2000), page: String(data.html_url || "") };
}

/** Windows' own tar (bsdtar): a GNU tar from Git on the PATH reads "C:\..." as a remote host. */
const tarBin = () => {
  if (process.platform !== "win32") return "tar";
  const own = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return existsSync(own) ? own : "tar";
};

/** Downloads and unpacks a release, and checks it is this package at that version and that it starts. Its folder. */
export async function stage(release, dir = STAGE) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "x"), { recursive: true });
  const response = await fetch(safe(release.tarball), { headers: HEADERS, signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`ดาวน์โหลดเวอร์ชัน ${release.version} ไม่ได้ (${response.status})`);
  if (Number(response.headers.get("content-length") || 0) > MAX_BYTES) throw new Error("ไฟล์อัปเดตใหญ่ผิดปกติ");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MAX_BYTES) throw new Error("ไฟล์อัปเดตใหญ่ผิดปกติ");
  writeFileSync(join(dir, "release.tar.gz"), data);
  // relative paths from inside the folder: nothing in them a tar could read as host:path
  const unpacked = spawnSync(tarBin(), ["-xzf", "../release.tar.gz"], { cwd: join(dir, "x"), encoding: "utf8", windowsHide: true });
  if (unpacked.status !== 0) throw new Error(`แตกไฟล์อัปเดตไม่ได้: ${(unpacked.stderr || unpacked.error?.message || "").trim().slice(0, 300)}`);
  const tops = readdirSync(join(dir, "x"));
  const top = tops.length === 1 ? join(dir, "x", tops[0]) : join(dir, "x");
  let pkg = {};
  try { pkg = JSON.parse(readFileSync(join(top, "package.json"), "utf8")); } catch { /* checked below */ }
  if (pkg.name !== "homeday-ai-worker" || pkg.version !== release.version) throw new Error(`ไฟล์ใน release ไม่ใช่ homeday-ai-worker ${release.version}`);
  const started = spawnSync(process.execPath, [join(top, "bin", "homeday-ai-worker.mjs"), "version"], { cwd: top, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (started.status !== 0 || started.stdout.trim() !== release.version) {
    throw new Error(`เวอร์ชัน ${release.version} เปิดไม่ขึ้นบนเครื่องนี้: ${(started.stderr || started.stdout || started.error?.message || "").trim().slice(0, 300)}`);
  }
  return top;
}

/**
 * Puts the staged files in place of this folder's: each top-level entry of the release replaces the one here (so a
 * file the new version dropped from src/ goes too). Anything else in the folder stays. Puts the old ones back if a
 * step fails.
 */
export function replaceFiles(from, root = ROOT, backup = join(STAGE, "backup")) {
  if (isDev(root)) throw new Error("โฟลเดอร์นี้เป็น git checkout: อัปเดตด้วย git pull แทน");
  const names = readdirSync(from).filter((n) => !n.startsWith(".git"));
  rmSync(backup, { recursive: true, force: true });
  mkdirSync(backup, { recursive: true });
  const done = [];
  try {
    for (const name of names) {
      const here = join(root, name);
      if (existsSync(here)) cpSync(here, join(backup, name), { recursive: true });
      done.push(name);
      rmSync(here, { recursive: true, force: true });
      cpSync(join(from, name), here, { recursive: true });
    }
  } catch (error) {
    for (const name of done) {
      try {
        rmSync(join(root, name), { recursive: true, force: true });
        if (existsSync(join(backup, name))) cpSync(join(backup, name), join(root, name), { recursive: true });
      } catch { /* the rest still goes back */ }
    }
    throw new Error(`ใส่ไฟล์เวอร์ชันใหม่ไม่ได้ (คืนไฟล์เดิมแล้ว): ${error.message}`);
  }
}

/** Downloads, checks and installs a release into this folder. */
export async function install(release, { root = ROOT, dir = STAGE } = {}) {
  ensureHome();
  const top = await stage(release, dir);
  replaceFiles(top, root, join(dir, "backup"));
  rmSync(dir, { recursive: true, force: true });
}

/**
 * Starts the new code once this process is gone: a small process of the new version waits for it to exit, then
 * registers and starts the sign-in task again (or, with none, starts the worker with its icon).
 */
export function relaunch() {
  spawn(process.execPath, [BIN, "after-update", String(process.pid)], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true }).unref();
}

/**
 * The running worker's updater, for the status page: what it knows, and tick(), called by the worker loop about
 * every second, which checks when it is time and installs once no job is running.
 *   status: "idle" | "checking" | "available" (auto-update off) | "waiting" (for jobs to finish) | "installing"
 *           | "restarting" | "error" | "dev"
 */
export const updater = {
  current: VERSION,
  latest: "",
  page: "",
  notes: "",
  status: "idle",
  message: "",
  checkedAt: 0,
  nextCheckAt: Date.now() + FIRST_CHECK_MS,
  busy: false,
  release: null,
  onChange: () => {},
};

const set = (patch) => { Object.assign(updater, patch); updater.onChange(); };
export const autoUpdate = () => readConfig().autoUpdate !== false;
/** Take no new jobs: an update waits for the running ones. */
export const draining = () => ["waiting", "installing", "restarting"].includes(updater.status);

/** Asks GitHub now. apply: install it (when idle) even with auto-update off. Resolves what to tell the user. */
export async function checkNow({ apply = false, url } = {}) {
  if (updater.busy) return "กำลังตรวจหรืออัปเดตอยู่";
  updater.busy = true;
  set({ status: draining() ? updater.status : "checking", message: "" });
  try {
    const release = await latestRelease({ url });
    const later = newer(release.version, VERSION);
    updater.nextCheckAt = Date.now() + CHECK_MS;
    set({ latest: release.version, page: release.page, notes: release.notes, checkedAt: Date.now(), release: later ? release : null });
    if (!later) { set({ status: "idle" }); return `เป็นเวอร์ชันล่าสุดแล้ว (v${VERSION})`; }
    if (isDev()) { set({ status: "dev" }); return `มีเวอร์ชัน ${release.version} แต่โฟลเดอร์นี้เป็น git checkout: อัปเดตด้วย git pull`; }
    if (apply || autoUpdate()) {
      if (updater.status !== "waiting") log(`มีเวอร์ชันใหม่ ${release.version}: จะอัปเดตเมื่องานที่ทำอยู่เสร็จ (ระหว่างนี้ไม่รับงานใหม่)`);
      set({ status: "waiting" });
      return `จะอัปเดตเป็น v${release.version} เมื่องานที่ทำอยู่เสร็จ`;
    }
    set({ status: "available" });
    return `มีเวอร์ชันใหม่ v${release.version} กด “อัปเดตเลย” ได้`;
  } catch (error) {
    updater.nextCheckAt = Date.now() + RETRY_MS;
    set({ status: "error", message: error.message, checkedAt: Date.now() });
    throw error;
  } finally {
    updater.busy = false;
  }
}

/** One step of the updater. idle: no job running. restart(): end this worker so the new code starts. */
export function tick({ idle, restart }) {
  if (updater.busy) return;
  if (updater.status === "waiting" && idle && updater.release) {
    updater.busy = true;
    const release = updater.release;
    set({ status: "installing", message: "" });
    log(`กำลังอัปเดตเป็นเวอร์ชัน ${release.version}…`);
    install(release)
      .then(() => {
        set({ status: "restarting" });
        log(`อัปเดตเป็นเวอร์ชัน ${release.version} แล้ว: เปิดใหม่ด้วยเวอร์ชันใหม่`);
        relaunch();
        restart();
      })
      .catch((error) => {
        log(`อัปเดตไม่สำเร็จ: ${error.message} (ใช้เวอร์ชัน ${VERSION} ต่อ จะลองใหม่ภายหลัง)`);
        updater.nextCheckAt = Date.now() + RETRY_MS;
        set({ status: "error", message: error.message, release: null });
      })
      .finally(() => { updater.busy = false; });
    return;
  }
  if (Date.now() >= updater.nextCheckAt) {
    updater.nextCheckAt = Date.now() + CHECK_MS;
    checkNow().catch((error) => log(`ตรวจอัปเดตไม่ได้: ${error.message}`));
  }
}
