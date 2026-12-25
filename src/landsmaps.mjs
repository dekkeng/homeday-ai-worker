import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { call } from "./client.mjs";
import { addJob } from "./history.mjs";
import { host, log } from "./log.mjs";

/*
 * Deed lookups on LandsMaps (กรมที่ดิน), for apps whose server cannot reach it (it refuses servers outside Thailand).
 * PROTOCOL.md "lookup". Off until the computer's owner switches it on. No AI runs and no plan is used, so an app may
 * hand one computer the lookups of its whole team.
 *
 * The app sends only a province, a district and a deed number. The steps are fixed here: this computer's Chrome or
 * Edge opens, unseen, with an empty profile of its own (none of the owner's sign-ins, tabs or cookies), searches the
 * public page as a person would, and is closed. An app cannot name an address, a script or a program.
 *
 * LandsMaps allows people who are not registered 20 searches a day. Past that its page says "ไม่พบข้อมูล", as for a deed
 * that does not exist; only the answer behind it names the limit. That is read and respected: no lookups are taken
 * until the next day in Thailand.
 */

const SITE = "https://landsmaps.dol.go.th/";
const KIND = "landsmaps";
const LIMIT_MS = 40_000;
const LIMIT_MESSAGE = "LandsMaps ให้ค้นได้ 20 ครั้งต่อวัน และวันนี้ใช้ครบแล้ว";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Chrome or Edge on this computer (CHROME_BIN names another), or null. */
export function findBrowser() {
  const win = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const paths = process.env.CHROME_BIN ? [process.env.CHROME_BIN]
    : process.platform === "win32" ? [...win.map((d) => join(d, "Google", "Chrome", "Application", "chrome.exe")), ...win.map((d) => join(d, "Microsoft", "Edge", "Application", "msedge.exe"))]
    : process.platform === "darwin" ? ["", homedir()].flatMap((d) => [`${d}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, `${d}/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`])
    : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
  return paths.find((p) => existsSync(p)) || null;
}

/** Whether this computer takes lookups: switched on by its owner, and with a browser. */
export const takesLookups = (config) => config.landsmaps === true && Boolean(findBrowser());

/** The app's request, checked: plain Thai names and a number, nothing else. Null when it is not one. */
export function cleanLookup(job) {
  if (!job || job.kind !== KIND || typeof job.id !== "string" || !/^[\w-]{8,64}$/.test(job.id)) return null;
  const name = (v) => (typeof v === "string" && /^[฀-๿ .]{2,60}$/.test(v.trim()) ? v.trim() : "");
  const province = name(job.province), district = name(job.district), deedNo = String(job.deedNo ?? "");
  return province && district && /^\d{1,10}$/.test(deedNo) ? { id: job.id, province, district, deedNo, image: job.image === true } : null;
}

/** A browser of its own, spoken to through a pipe (no port is opened). Its profile goes when it closes. */
async function openPage(exe) {
  const profile = mkdtempSync(join(tmpdir(), "hdw-landsmaps-"));
  const child = spawn(exe, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--mute-audio", "--lang=th-TH", "--window-size=1280,900", "about:blank"],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
  const waiting = new Map();
  const listeners = [];
  let next = 0, rest = Buffer.alloc(0), session, gone = false;
  const exited = new Promise((done) => {
    const end = () => { gone = true; for (const w of waiting.values()) w.reject(new Error("เบราว์เซอร์ปิดไปก่อนค้นเสร็จ")); waiting.clear(); done(); };
    child.once("exit", end);
    child.once("error", end);
  });
  child.stdio[3].on("error", () => {});
  child.stdio[4].on("error", () => {});
  child.stdio[4].on("data", (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    for (let at; (at = rest.indexOf(0)) >= 0; rest = rest.subarray(at + 1)) {
      const message = JSON.parse(rest.subarray(0, at).toString("utf8"));
      if (message.method) { for (const fn of listeners) fn(message.method, message.params); continue; }
      const w = waiting.get(message.id);
      if (!w) continue;
      waiting.delete(message.id);
      if (message.error) w.reject(new Error(message.error.message)); else w.resolve(message.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (gone) return reject(new Error("เปิดเบราว์เซอร์ไม่ได้"));
    const id = ++next;
    waiting.set(id, { resolve, reject });
    child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
  });
  const close = async () => {
    session = undefined;
    if (!gone) send("Browser.close").catch(() => {});
    await Promise.race([exited, sleep(3000)]);
    if (!gone) { child.kill(); await Promise.race([exited, sleep(2000)]); }
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the system's temp folder is cleared anyway */ }
  };
  try {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  } catch (error) {
    await close();
    throw error;
  }
  /** Runs one of the functions below in the page. */
  const run = async (fn, ...args) => {
    const r = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] || "หน้าเว็บทำงานผิดพลาด");
    return r.result.value;
  };
  /** Asks until the answer is truthy (the page may still be loading); throws `what` when time is up. */
  const until = async (what, ms, fn, ...args) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      const value = await run(fn, ...args).catch((error) => { if (gone) throw error; return null; });
      if (value) return value;
    }
    throw new Error(`LandsMaps ไม่ตอบสนองขณะ${what}`);
  };
  return { send, run, until, close, on: (fn) => listeners.push(fn) };
}

/** Whether the site's own answer to a search says the day's searches are used up. */
export const overLimit = (body) => /เกินจำกัด/.test(String(body ?? ""));

/* ── run inside the page: each is sent as text, so it uses nothing from outside itself ── */

const pick = (id, name, coded) => {
  const select = document.getElementById(id);
  if (!select || select.options.length < 2) return null;
  const text = (o) => (coded ? o.textContent.trim().replace(/^\d+\s*-\s*/, "").replace(/^(อำเภอ|เขต)\s*/, "").trim() : o.textContent.trim());
  const option = Array.from(select.options).find((o) => text(o) === name);
  if (!option) return "missing";
  select.value = option.value;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return "ok";
};
const startSearch = () => { document.getElementById("btnSearch").click(); };
const focusDeed = () => { const el = document.getElementById("faketxtparcelno"); el.value = ""; el.focus(); return true; };
/** The result panel's rows by their stable label key ("01" = เลขโฉนด …), or "not_found"; a notice in the way is acknowledged. */
const readResult = () => {
  const first = document.querySelector('[data-i18n="Info.label.01"]');
  if (first?.closest(".row")?.querySelector(".col-8")?.textContent.trim()) {
    const out = {};
    for (const span of document.querySelectorAll('[data-i18n^="Info.label."]')) {
      const key = span.getAttribute("data-i18n").slice("Info.label.".length);
      const row = span.closest(".row");
      if (!row || row.hidden || key in out) continue;
      const value = row.querySelector(".col-8");
      if (value && !value.contains(span)) out[key] = value.textContent.replace(/\s+/g, " ").trim().slice(0, 300);
    }
    return out;
  }
  const popups = Array.from(document.querySelectorAll(".swal2-popup"));
  if (popups.some((p) => /ไม่พบข้อมูล/.test(p.textContent))) return "not_found";
  // an empty one is only showing that the page is searching
  const says = (p) => [".swal2-title", ".swal2-html-container"].some((part) => p.querySelector(part)?.innerText.trim());
  popups.find((p) => !p.classList.contains("swal2-hide") && p.offsetParent !== null && says(p))?.querySelector(".swal2-confirm")?.click();
  return null;
};
/** Closes the news pop-up that opens over the map, and hides it meanwhile. The parcel's panel stays open. */
const clearNews = () => {
  if (!document.getElementById("hdw-map")) {
    const style = document.createElement("style");
    style.id = "hdw-map";
    style.textContent = ".modal,.modal-backdrop,.swal2-container{opacity:0 !important;pointer-events:none !important}";
    document.head.append(style);
  }
  document.querySelectorAll(".modal.show [data-bs-dismiss=modal], .modal.show [data-dismiss=modal], .modal.show .close, .modal.show .btn-close").forEach((b) => b.click());
};
/** Where the pin is: under the middle of the parcel's panel. */
const pinSpot = () => {
  const r = document.getElementById("infotext")?.getBoundingClientRect();
  return r?.width ? { x: r.x + r.width / 2, y: r.bottom + 60 } : null;
};

/** How many steps to zoom in so the plot is seen well and still fits: fewer for a bigger one. */
export const zoomSteps = (area) => {
  const rai = Number(/([\d,]+)\s*ไร่/.exec(area || "")?.[1].replace(/,/g, "") ?? 0);
  return rai >= 20 ? 0 : rai >= 4 ? 1 : 2;
};

/** The screen as a person sees it: the parcel's panel (number, area, price, coordinates) over its place on the map. */
async function pictureOf(page, fields) {
  // the search needs the wide page; a tall one leaves room for the map under the panel
  await page.send("Emulation.setDeviceMetricsOverride", { width: 860, height: 1270, deviceScaleFactor: 1, mobile: false });
  const wait = async (times) => { for (let i = 0; i < times; i++) { await page.run(clearNews); await sleep(500); } };
  await wait(3);
  const pin = await page.run(pinSpot);
  // the map zooms towards where the mouse last was, not where the wheel turned: move it to the pin first
  if (pin) await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pin });
  for (let i = pin ? zoomSteps(fields["08"]) : 0; i > 0; i--) {
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...pin, deltaX: 0, deltaY: -300 });
    await wait(2);
  }
  // the satellite photo of the new view
  await wait(8);
  if (!(await page.run(pinSpot))) throw new Error("ไม่เห็นหน้าต่างข้อมูลแปลง");
  return (await page.send("Page.captureScreenshot", { format: "jpeg", quality: 82 })).data;
}

/**
 * One lookup: { status: "found", fields, image? } (fields by label key, image = base64 JPEG of the map with the
 * parcel's panel), { status: "not_found" }, { status: "invalid", message } or { status: "limited", message } (the day's searches are used up). Throws when the site or the browser fails.
 */
export async function searchLandsMaps({ province, district, deedNo, image }, { exe = findBrowser(), limit = LIMIT_MS } = {}) {
  if (!exe) throw new Error("ไม่พบ Chrome หรือ Edge บนเครื่องนี้");
  const end = Date.now() + limit;
  const page = await openPage(exe);
  const timer = setTimeout(() => void page.close(), limit);
  try {
    // the page's own search request: its answer tells "no such deed" from "no searches left today"
    let request = "", answer = "";
    page.on((method, p) => {
      if (method === "Network.responseReceived" && /\/GetParcelByParcelNo\//.test(p.response?.url || "")) request = p.requestId;
      if (method === "Network.loadingFinished" && request && p.requestId === request) page.send("Network.getResponseBody", { requestId: request }).then((r) => { answer = r.body; }, () => {});
    });
    await page.send("Network.enable");
    await page.send("Page.navigate", { url: SITE });
    if ((await page.until("เปิดเว็บ", 20_000, pick, "cbprovince", province, false)) === "missing") return { status: "invalid", message: `LandsMaps ไม่รู้จักจังหวัด “${province}”` };
    // a choice made before the page's own scripts are ready is missed: choose the province again until its districts come
    let chosen = null;
    for (let tries = 0; !chosen; tries++) {
      try { chosen = await page.until("เลือกอำเภอ", 3500, pick, "cbamphur", district, true); } catch (error) {
        if (tries >= 3) throw error;
        await page.run(pick, "cbprovince", province, false);
      }
    }
    if (chosen === "missing") return { status: "invalid", message: `ไม่พบอำเภอ/เขต “${district}” ในจังหวัด${province}` };
    await page.run(focusDeed);
    await page.send("Input.insertText", { text: deedNo });
    await page.run(startSearch);
    const limited = { status: "limited", message: LIMIT_MESSAGE };
    let fields = null;
    for (const wait = Date.now() + 25_000; !fields; await sleep(250)) {
      if (overLimit(answer)) return limited;
      if (Date.now() > wait) throw new Error("LandsMaps ไม่ตอบสนองขณะรอผลค้นหา");
      fields = await page.run(readResult);
    }
    if (fields === "not_found") {
      for (let i = 0; i < 10 && !answer; i++) await sleep(200);
      return overLimit(answer) ? limited : { status: "not_found" };
    }
    // the page writes the numbers first and the words around them ("ไร่", "งาน") after: read until it stays the same
    for (let i = 0; i < 10; i++) {
      await sleep(400);
      const again = await page.run(readResult);
      if (!again || again === "not_found") break;
      const same = JSON.stringify(again) === JSON.stringify(fields);
      fields = again;
      if (same && /ไร่/.test(fields["08"] || "")) break;
    }
    const found = { status: "found", fields };
    // the satellite photo takes about 8 seconds; without time for it, or when it fails, the parcel still goes back
    if (image && end - Date.now() > 11_000) {
      try {
        found.image = await pictureOf(page, fields);
      } catch (error) { log(`ถ่ายรูปแปลงไม่สำเร็จ: ${error.message}`); }
    }
    return found;
  } finally {
    clearTimeout(timer);
    await page.close();
  }
}

let busy = false;
export const lookupBusy = () => busy;

/** The next midnight in Thailand (UTC+7), when the site's daily count starts again. */
export const nextDay = (now = Date.now()) => (Math.floor((now + 7 * 3600_000) / 86_400_000) + 1) * 86_400_000 - 7 * 3600_000;
let limitedUntil = 0;

/** What a poll says about lookups: one at a time, and none until tomorrow once the day's searches are used up. */
export const lookupOffer = (config, draining) => {
  if (!takesLookups(config)) return null;
  const limited = limitedUntil > Date.now();
  return { kinds: [KIND], free: !busy && !draining && !limited, ...(limited ? { limitedUntil: new Date(limitedUntil).toISOString() } : {}) };
};

/** Does the lookup an app handed over and sends the result back. `search` is replaced in tests. */
export async function runLookup(connection, raw, { search = searchLandsMaps } = {}) {
  if (busy || !raw) return false;
  const job = cleanLookup(raw);
  const app = connection.name || host(connection.url);
  if (!job) { log(`${app}: งานค้นโฉนดไม่ถูกรูปแบบ ไม่ทำ`); return false; }
  busy = true;
  const at = Date.now();
  const label = `ค้นโฉนด ${job.deedNo} อ.${job.district} จ.${job.province}`;
  log(`→ ${app} ${label} (LandsMaps)`);
  let result;
  try { result = await search(job); } catch (error) { result = { status: "failed", message: String(error?.message || error).slice(0, 300) }; }
  if (result.status === "limited") limitedUntil = nextDay();
  try { await call(connection, "lookup", { id: job.id, ...result }); } catch (error) { log(`ส่งผล ${label} ไม่สำเร็จ: ${error.message}`); }
  busy = false;
  const seconds = Math.round((Date.now() - at) / 1000);
  const ok = !["failed", "limited"].includes(result.status);
  addJob({ app, id: job.id, label, engine: "LandsMaps", model: "", at, seconds, ok, error: ok ? "" : result.message, chars: 0, searches: 0, images: result.image ? 1 : 0 });
  log(ok ? `✓ ${app} ${label}: ${result.status === "found" ? "พบ" : result.status === "not_found" ? "ไม่พบโฉนด" : result.message} ใน ${seconds} วิ` : `✗ ${app} ${label}: ${result.message}`);
  return true;
}
