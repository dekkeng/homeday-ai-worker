import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORY, LOG, WORK, ensureHome } from "./paths.mjs";

/*
 * What the worker keeps of its past, and for how long: the jobs it did (history.json, shown on the status page)
 * for 7 days, cleared of older ones once a day; its log (worker.log) for the last 24 hours, trimmed every hour.
 * The status page clears one job or all of them by hand.
 */

const DAY = 24 * 60 * 60_000;
export const KEEP_JOBS_MS = 7 * DAY;
export const KEEP_LOG_MS = DAY;
const MAX_JOBS = 2000;

let jobs = null;
let cleanedAt = 0;

function load() {
  if (jobs) return jobs;
  try {
    const data = JSON.parse(readFileSync(HISTORY, "utf8"));
    jobs = Array.isArray(data.jobs) ? data.jobs.filter((j) => j && j.key && j.at) : [];
    cleanedAt = Number(data.cleanedAt) || 0;
  } catch {
    jobs = [];
  }
  return jobs;
}

function save() {
  try {
    ensureHome();
    writeFileSync(`${HISTORY}.tmp`, JSON.stringify({ cleanedAt, jobs }));
    renameSync(`${HISTORY}.tmp`, HISTORY);
  } catch { /* the history must never stop the worker */ }
}

/** The jobs done, newest first. */
export const history = () => load();

/** Adds a job done (newest first) and saves it. */
export function addJob(entry) {
  load();
  jobs.unshift({ key: `${entry.at}-${Math.random().toString(36).slice(2, 8)}`, ...entry });
  if (jobs.length > MAX_JOBS) jobs.length = MAX_JOBS;
  save();
}

/** Clears one job by its key. Returns whether it was there. */
export function clearJob(key) {
  load();
  const before = jobs.length;
  if (key) jobs = jobs.filter((j) => j.key !== key);
  if (jobs.length === before) return false;
  save();
  return true;
}

/** Clears every job. Returns how many went. */
export function clearAllJobs() {
  load();
  const count = jobs.length;
  jobs = [];
  save();
  return count;
}

/** Drops the jobs older than 7 days, and the job folders a crash left in the work folder. Returns how many jobs went. */
export function pruneJobs(now = Date.now()) {
  load();
  const before = jobs.length;
  jobs = jobs.filter((j) => now - j.at < KEEP_JOBS_MS);
  cleanedAt = now;
  save();
  try {
    for (const name of readdirSync(WORK)) {
      const path = join(WORK, name);
      if (name.startsWith("codex-") && now - statSync(path).mtimeMs >= KEEP_JOBS_MS) rmSync(path, { recursive: true, force: true });
    }
  } catch { /* ignore */ }
  return before - jobs.length;
}

/** Writes the time a log line starts with: d/m/yyyy (Buddhist year) HH:MM:SS, the way th-TH shows it. */
export function stamp(date = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear() + 543} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

const STAMP_RE = /^\[(\d{1,2})\/(\d{1,2})\/(\d{4}),? (\d{1,2}):(\d{2}):(\d{2})\]/;

/** The time a log line was written (local time), or null for a line that goes on from the one before. */
export function lineTime(line) {
  const m = STAMP_RE.exec(line);
  if (!m) return null;
  const year = Number(m[3]) > 2400 ? Number(m[3]) - 543 : Number(m[3]);
  return new Date(year, Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
}

/** Keeps only the lines of the last 24 hours in a log file (and the lines that go on from them); removes it if none. */
export function pruneLogFile(file, now = Date.now()) {
  if (!existsSync(file)) return;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  let keep = false;
  const kept = lines.filter((line) => {
    const at = lineTime(line);
    if (at !== null) keep = now - at < KEEP_LOG_MS;
    return keep && line !== "";
  });
  if (kept.length === lines.filter((l) => l !== "").length) return;
  if (kept.length) writeFileSync(file, `${kept.join("\n")}\n`);
  else rmSync(file, { force: true });
}

export function pruneLog(now = Date.now()) {
  for (const file of [LOG, `${LOG}.old`]) {
    try { pruneLogFile(file, now); } catch { /* logging must never stop the worker */ }
  }
}

let logPrunedAt = 0;
/**
 * The worker calls this every round: the log is trimmed to 24 hours every hour, the jobs older than 7 days go once a
 * day (when the worker starts, if a day went by since the last time). Returns how many jobs went, when they did.
 */
export function housekeep(now = Date.now()) {
  if (now - logPrunedAt >= 60 * 60_000) { logPrunedAt = now; pruneLog(now); }
  load();
  if (now - cleanedAt >= DAY) return pruneJobs(now);
  return 0;
}

/** Forgets what was loaded (tests that point HOMEDAY_AI_WORKER_HOME elsewhere). */
export const resetHistory = () => { jobs = null; cleanedAt = 0; logPrunedAt = 0; };
