import { createRequire } from "node:module";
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
let scriptBusy = false, waiting = 0;
const require = createRequire(import.meta.url);
export const catalogBusy = () => busy || scriptBusy;
export function catalogSlot(connection, draining = false) {
  if (connection.url !== endpoint || process.platform !== "win32") return null;
  try {
    const { profile, facebook } = JSON.parse(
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
    const script = join(
      process.env.LOCALAPPDATA,
      "Homeday",
      "RTCWorker",
      "public-http.cjs",
    );
    return {
      profile,
      facebook: facebook === true,
      exe,
      script,
      offer: {
        version: 1,
        free: !busy && waiting === 0 && !draining,
        scriptFree: !scriptBusy && !draining && existsSync(script),
      },
    };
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
  try {
    const { id, url, domain, browser, recipe } = job;
    const result = await exchange(slot, { id, url, domain, browser, recipe });
    if (!result) return;
    const { page, error } = result;
    if (!error && (!page || page.status !== 200 || typeof page.html !== "string"))
      throw Error("Invalid page");
    await call(
      { ...connection, url: "https://rtc.homeday.co.th/api/crawler-worker" },
      "finish",
      { id: job.id, lease: job.lease, page, error },
    );
    log("RTC งานเว็บ #" + job.id + (error ? " อ่านไม่ได้" : " ส่งผลแล้ว"));
  } catch {
    log("RTC ส่งผลการอ่านเว็บไม่สำเร็จ รอรับงานใหม่");
  }
}

// Use the same local mailbox for Facebook and portals. A queued search reserves
// the next opening so long-running catalog rounds cannot starve it.
export async function readFacebook(connection, slot, id, facebook, stopped) {
  if (connection.url !== endpoint || !slot?.facebook || !Number.isSafeInteger(id))
    throw Error("RTC Facebook is not enabled");
  waiting++;
  try {
    const deadline = Date.now() + 300000;
    while (busy && Date.now() < deadline && !stopped()) await sleep(400);
    if (busy || stopped()) throw Error("รอคิว Chrome ไม่สำเร็จ");
    const result = await exchange(slot, { id, facebook });
    if (!result?.posts?.length)
      throw Error(result?.error?.message || "ตรวจส่วนเสริม RTC เวอร์ชัน 1.1 และสิทธิ์ Facebook ใน Chrome");
    return result.posts;
  } finally {
    waiting--;
  }
}

async function exchange(slot, job) {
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
        facebook: job.facebook,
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
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    for (const file of [inbox, temp, out])
      try {
        unlinkSync(file);
      } catch {}
    busy = false;
  }
}
export async function runPublicCatalog(connection, slot, job) {
  if (
    scriptBusy ||
    connection.url !== endpoint ||
    !slot?.offer.scriptFree ||
    !job ||
    !Number.isSafeInteger(job.id) ||
    !job.lease ||
    job.browser !== false ||
    !["propertyhub.in.th", "zmyhome.com"].includes(job.domain)
  )
    return;
  scriptBusy = true;
  try {
    const { fetchCrawlPage, CrawlError } = require(slot.script);
    let result;
    try {
      const { url, status, type, html } = await fetchCrawlPage(
        job.url,
        job.domain,
      );
      result = { page: { url, status, type, html } };
    } catch (e) {
      const code = e instanceof CrawlError ? e.code : "retry";
      result = {
        error: {
          code: ["retry", "blocked"].includes(code) ? code : "failed",
          httpStatus: e.httpStatus,
          message:
            e instanceof CrawlError ? e.message.slice(0, 500) : "เชื่อมต่อเว็บไม่ได้",
        },
      };
    }
    await call(
      { ...connection, url: "https://rtc.homeday.co.th/api/crawler-worker" },
      "finish",
      { id: job.id, lease: job.lease, ...result },
    );
    if (result.error)
      log("RTC " + job.domain + " #" + job.id + " " + result.error.code);
  } catch {
    log("RTC ส่งผลหน้าเว็บไม่สำเร็จ รอรับงานใหม่");
  } finally {
    scriptBusy = false;
  }
}
