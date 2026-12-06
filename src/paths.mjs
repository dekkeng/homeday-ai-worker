import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where the worker keeps its connections, log and lock (HOMEDAY_AI_WORKER_HOME moves it, e.g. for tests). */
export const HOME = process.env.HOMEDAY_AI_WORKER_HOME || join(homedir(), ".homeday-ai-worker");
export const CONFIG = join(HOME, "config.json");
export const LOG = join(HOME, "worker.log");
export const LOCK = join(HOME, "worker.lock");
/** The working folder Claude Code and Codex run in: empty, nothing of this computer's in it. */
export const WORK = join(HOME, "work");
/** This package's folder and its command-line entry (the sign-in task runs it). */
export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const BIN = join(ROOT, "bin", "homeday-ai-worker.mjs");
export const VERSION = "1.0.0";
/** The protocol this worker speaks (PROTOCOL.md). */
export const PROTOCOL = 1;

export function ensureHome() {
  mkdirSync(WORK, { recursive: true });
}
