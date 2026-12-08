import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = mkdtempSync(join(tmpdir(), "hdw-history-"));
process.env.HOMEDAY_AI_WORKER_HOME = HOME;
const h = await import("../src/history.mjs");
const { HISTORY, LOG, WORK } = await import("../src/paths.mjs");

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

test("log lines carry a time that reads back, old th-TH lines included", () => {
  const at = new Date(2026, 11, 8, 9, 5, 7);
  assert.equal(h.stamp(at), "8/12/2569 09:05:07");
  assert.equal(h.lineTime(`[${h.stamp(at)}] ✓ งาน`), at.getTime());
  assert.equal(h.lineTime(`[${at.toLocaleString("th-TH", { hour12: false })}] x`), at.getTime());
  assert.equal(h.lineTime("  ต่อจากบรรทัดก่อน"), null);
});

test("the log keeps only its last 24 hours, with the lines that go on from them", () => {
  mkdirSync(HOME, { recursive: true });
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const line = (ago, text) => `[${h.stamp(new Date(now - ago))}] ${text}`;
  writeFileSync(LOG, [line(30 * HOUR, "old"), "  old detail", line(23 * HOUR, "kept"), "  kept detail", line(1000, "new"), ""].join("\n"));
  writeFileSync(`${LOG}.old`, `${line(3 * DAY, "older")}\n`);
  h.pruneLog(now);
  assert.deepEqual(readFileSync(LOG, "utf8").trimEnd().split("\n").map((l) => l.replace(/^\[[^\]]+\] /, "")), ["kept", "  kept detail", "new"]);
  assert.ok(!existsSync(`${LOG}.old`), "a file with nothing of the last day goes");
});

test("jobs: kept 7 days and cleared of older ones once a day, one or all cleared by hand", () => {
  h.resetHistory();
  const now = Date.now();
  h.addJob({ app: "A", id: 1, at: now - 8 * DAY, ok: true });
  h.addJob({ app: "A", id: 2, at: now - 2 * DAY, ok: true });
  h.addJob({ app: "B", id: 3, at: now - HOUR, ok: false, error: "x" });
  assert.deepEqual(h.history().map((j) => j.id), [3, 2, 1], "newest first");

  // saved: a restarted worker still has them
  h.resetHistory();
  assert.equal(h.history().length, 3);

  // never cleaned yet: the first round cleans; the next ones within a day do nothing
  assert.equal(h.housekeep(now), 1);
  assert.deepEqual(h.history().map((j) => j.id), [3, 2]);
  h.addJob({ app: "A", id: 4, at: now - 10 * DAY, ok: true });
  assert.equal(h.housekeep(now + 23 * HOUR), 0, "once a day");
  h.resetHistory();
  assert.equal(h.housekeep(now + 23 * HOUR), 0, "the last clean is remembered across restarts");
  assert.equal(h.housekeep(now + DAY), 1, "a day later it cleans again");
  assert.deepEqual(h.history().map((j) => j.id), [3, 2]);

  const key = h.history()[0].key;
  assert.equal(h.clearJob(key), true);
  assert.equal(h.clearJob(key), false, "already gone");
  assert.equal(h.clearJob(""), false, "no key clears nothing");
  assert.deepEqual(h.history().map((j) => j.id), [2]);
  assert.equal(h.clearAllJobs(), 1);
  assert.deepEqual(JSON.parse(readFileSync(HISTORY, "utf8")).jobs, []);
});

test("the daily clean also removes job folders a crash left behind, not new ones", () => {
  h.resetHistory();
  const stale = join(WORK, "codex-1-old");
  const fresh = join(WORK, "codex-2-new");
  mkdirSync(stale, { recursive: true });
  mkdirSync(fresh, { recursive: true });
  const old = new Date(Date.now() - 8 * DAY);
  utimesSync(stale, old, old);
  h.pruneJobs();
  assert.ok(!existsSync(stale));
  assert.ok(existsSync(fresh));
});
