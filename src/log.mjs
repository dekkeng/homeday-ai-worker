import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { ensureHome, LOG } from "./paths.mjs";

let quiet = false;
let off = false;
/** Writes nothing more, not even the file (a worker deleting its own data folder as it uninstalls). */
export const stopLogging = () => { off = true; };
/** Logs only to the file (commands that print their own output). */
export const setQuiet = (value) => { quiet = value; };

export function log(...parts) {
  if (off) return;
  const line = `[${new Date().toLocaleString("th-TH", { hour12: false })}] ${parts.join(" ")}`;
  if (!quiet) console.log(line);
  try {
    ensureHome();
    if (existsSync(LOG) && statSync(LOG).size > 2_000_000) renameSync(LOG, `${LOG}.old`);
    appendFileSync(LOG, `${line}\n`);
  } catch { /* logging must never stop the worker */ }
}

export const host = (url) => { try { return new URL(url).host; } catch { return String(url); } };
