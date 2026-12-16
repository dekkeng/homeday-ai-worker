// Optional, independent browser slot. Only an explicitly configured local bridge
// may receive jobs. Never accept an executable, path or browser profile from the app.
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { HOME } from "./paths.mjs";
import { call } from "./client.mjs";
import { log } from "./log.mjs";

const endpoint = "https://rtc.homeday.co.th/api/ai-worker";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let busy = false,
  lastWake = 0;
export const catalogBusy = () => busy;
export function catalogSlot(connection, draining = false) {
  if (connection.url !== endpoint || process.platform !== "win32") return null;
  try {
    const { profile } = JSON.parse(
      readFileSync(join(HOME, "rtc-browser.json"), "utf8"),
    );
    if (!/^(Default|Profile \d+)$/.test(profile)) return null;
    const exe = join(
      process.env.ProgramFiles,
      "Google",
      "Chrome",
      "Application",
      "chrome.exe",
    );
    if (!existsSync(exe)) return null;
    return { profile, exe, offer: { version: 1, free: !busy && !draining } };
  } catch {
    return null;
  }
}
export async function runCatalog(connection, slot, job) {
  if (
    busy ||
    !slot?.offer.free ||
    !job ||
    connection.url !== endpoint ||
    !Number.isSafeInteger(job.id) ||
    typeof job.lease !== "string" ||
    !job.url
  )
    return;
  busy = true;
  const id = randomUUID(),
    inbox = join(HOME, "rtc-request.json"),
    out = join(HOME, "rtc-result-" + id + ".json");
  const temp = inbox + "." + id;
  try {
    const expires = Date.now() + 100000;
    writeFileSync(
      temp,
      JSON.stringify({
        id,
        expires,
        url: job.url,
        domain: job.domain,
        browser: job.browser,
        recipe: job.recipe,
      }),
      { flag: "wx", mode: 0o600 },
    );
    renameSync(temp, inbox);
    const recent =
      existsSync(join(HOME, "rtc-ready")) &&
      Date.now() - statSync(join(HOME, "rtc-ready")).mtimeMs < 15000;
    if (!recent && Date.now() - lastWake > 180000) {
      lastWake = Date.now();
      const child = spawn(
        slot.exe,
        [
          "--profile-directory=" + slot.profile,
          "--start-minimized",
          "about:blank",
        ],
        { detached: true, stdio: "ignore", windowsHide: true },
      );
      child.on("error", () => log("RTC เปิด Chrome ไม่สำเร็จ"));
      child.unref();
    }
    log("RTC รับงานเว็บ #" + job.id);
    while (Date.now() < expires && !existsSync(out)) await sleep(600);
    if (!existsSync(out)) {
      log("RTC รอ Chrome เชื่อมต่อใหม่");
      return;
    }
    const result = JSON.parse(readFileSync(out, "utf8"));
    const { page, error } = result;
    if (
      !error &&
      (!page || page.status !== 200 || typeof page.html !== "string")
    )
      throw Error("Invalid page");
    await call(
      { ...connection, url: "https://rtc.homeday.co.th/api/crawler-worker" },
      "finish",
      { id: job.id, lease: job.lease, page, error },
    );
    log("RTC งานเว็บ #" + job.id + (error ? " อ่านไม่ได้" : " ส่งผลแล้ว"));
  } catch {
    log("RTC ส่งผลการอ่านเว็บไม่สำเร็จ รอรับงานใหม่");
  } finally {
    for (const file of [inbox, temp, out])
      try {
        unlinkSync(file);
      } catch {}
    busy = false;
  }
}
