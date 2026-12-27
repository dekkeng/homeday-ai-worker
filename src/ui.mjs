import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { call } from "./client.mjs";
import { addConnection, autoConnects, concurrencyOf, defaultsOf, enginesOf, intervalText, parseInterval, pollSecondsOf, readConfig, removeConnection, setSettings, updateConnection } from "./config.mjs";
import { busy, checkLatest, installOrUpdate, latestOf, newer, runsItself } from "./engine-admin.mjs";
import { command, withoutKeys } from "./engines/common.mjs";
import { ENGINES } from "./engines/index.mjs";
import { parseKey } from "./key.mjs";
import { discover, endpointOf, linkViaBrowser, openBrowser } from "./link.mjs";
import { clearAllJobs, clearJob, history } from "./history.mjs";
import { host, log, stopLogging } from "./log.mjs";
import { HOME, LOG, PROTOCOL, VERSION, ensureHome } from "./paths.mjs";
import { forgetService, install, installed, uninstall } from "./service.mjs";
import { uninstallAll } from "./uninstall.mjs";
import { autoUpdate, checkNow, isDev, updater } from "./update.mjs";
import { hub } from "./worker.mjs";
import { findBrowser, lookupOffer } from "./landsmaps.mjs";
import { PAGE } from "./ui-page.mjs";

/*
 * The status page: a small web page served by the running worker on 127.0.0.1 only, opened from the tray icon or
 * `homeday-ai-worker open`. It shows the engines and their sign-in, each app and its answer, the jobs, and the log,
 * and changes the settings. Nothing outside this computer can reach it, and a page from another site cannot drive
 * it: the Host must be this address, every call needs the session cookie set from the secret in ui.json, and
 * changes need a custom header (which a cross-site page cannot send without a preflight this server never allows).
 */

export const UI_FILE = join(HOME, "ui.json");

/** The running worker's status page address (with the secret that opens it), or null. */
export function uiAddress() {
  try {
    const data = JSON.parse(readFileSync(UI_FILE, "utf8"));
    process.kill(data.pid, 0);
    return `http://127.0.0.1:${data.port}/?t=${data.token}`;
  } catch {
    return null;
  }
}

/** Opens a visible terminal running a command (signing in, installing a CLI), so its owner can answer it. */
function terminal(title, file, args) {
  const env = withoutKeys(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL"]);
  const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
  if (process.platform === "win32") {
    const line = [file, ...args].map(quote).join(" ");
    spawn("cmd.exe", ["/c", `start "${title}" cmd.exe /k "${line}"`], { env, detached: true, stdio: "ignore", windowsVerbatimArguments: true, windowsHide: false }).unref();
    return "";
  }
  const line = [file, ...args].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ");
  if (process.platform === "darwin") {
    spawn("osascript", ["-e", `tell application "Terminal" to do script "${line.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`, "-e", 'tell application "Terminal" to activate'], { env, detached: true, stdio: "ignore" }).unref();
    return "";
  }
  return `เปิดเทอร์มินัลแล้วรัน: ${line}`;
}

let autostart = null;
const refreshAutostart = () => { try { autostart = installed(); } catch { autostart = null; } };
const linking = new Map();
let notice = null;
const say = (text, ok = true) => { notice = { text, ok, at: Date.now() }; };

function logTail(lines = 80) {
  try { return existsSync(LOG) ? readFileSync(LOG, "utf8").trimEnd().split(/\r?\n/).slice(-lines) : []; } catch { return []; }
}

export function stateOf() {
  const config = readConfig();
  return {
    version: VERSION,
    computer: hostname(),
    pid: process.pid,
    startedAt: hub.startedAt,
    paused: config.paused,
    concurrency: concurrencyOf(config),
    autoConnect: autoConnects(config),
    landsmaps: { on: config.landsmaps === true, browser: Boolean(findBrowser()), limitedUntil: lookupOffer(config, false)?.limitedUntil || null },
    autostart,
    platform: process.platform,
    update: {
      latest: updater.latest, status: updater.status, message: updater.message, checkedAt: updater.checkedAt,
      page: updater.page, auto: autoUpdate(), dev: isDev(),
    },
    engines: Object.values(hub.engines).map((e) => ({
      id: e.id, label: e.label, about: e.plan, can: e.can, on: e.on, installed: Boolean(e.bin), ready: e.ready,
      signedIn: e.status?.loggedIn ?? null, version: e.status?.version || "", plan: e.status?.plan || "",
      account: e.status?.account || "", warning: e.status?.warning || "", login: ENGINES[e.id]?.LOGIN !== null,
      latest: latestOf(e.id), outdated: Boolean(e.bin && latestOf(e.id) && newer(latestOf(e.id), e.status?.version)), busy: busy.get(e.id) || "",
      choices: e.choices || [],
    })),
    defaults: defaultsOf(config),
    apps: config.connections.map((c) => {
      const seen = hub.apps.get(c.url);
      return {
        url: c.url, name: c.name, host: host(c.url), connected: Boolean(c.token), enabled: c.enabled, linking: linking.has(c.url),
        status: !c.token ? "new" : config.paused || !c.enabled ? "off" : seen?.status || "waiting", message: seen?.message || "",
        lastOkAt: seen?.lastOkAt || 0, limitedUntil: seen?.limitedUntil || null,
        pollSeconds: pollSecondsOf(c), nextPollAt: hub.nextPoll(c.url),
        running: [...hub.running.values()].filter((r) => r && r.app === c.name).length,
      };
    }),
    running: [...hub.running.values()].filter(Boolean).map(({ kill: _kill, ...r }) => r),
    recent: history().slice(0, 100),
    recentTotal: history().length,
    notice: notice && Date.now() - notice.at < 15_000 ? notice : null,
    log: logTail(),
  };
}

/**
 * Signs in on an app in the browser and connects it (in the background; the page shows the result). Saying no on
 * the app's allow page switches the app off, so the worker stops opening it by itself (its switch turns it back on).
 * auto: started by the worker, not a button; offline() is called when the app could not be reached.
 */
function connect(url, { auto = false, offline = () => {}, open } = {}) {
  if (linking.has(url)) return;
  linking.set(url, Date.now());
  const name = readConfig().connections.find((c) => c.url === url)?.name || host(url);
  if (!auto) say("เปิดเบราว์เซอร์แล้ว: ล็อกอินในระบบนั้น (ถ้ายังไม่ได้ล็อกอิน) แล้วกด “อนุญาต”");
  linkViaBrowser(url, open ? { open } : {})
    .then((entry) => say(`เชื่อมกับ ${entry.name} แล้ว${entry.account ? ` (บัญชี ${entry.account})` : ""}`))
    .catch((error) => {
      if (error.denied) {
        updateConnection(url, { enabled: false });
        log(`${name}: ไม่อนุญาต จึงปิดไว้ (จะไม่เปิดหน้าเชื่อมต่อเองอีก เปิดสวิตช์ในหน้าสถานะเพื่อเชื่อมใหม่)`);
        return say(`${name}: ไม่ได้อนุญาต ปิดไว้แล้ว (เปิดสวิตช์เมื่อจะเชื่อม)`, false);
      }
      if (auto && error.offline) { log(`เชื่อมต่อ ${name} อัตโนมัติ: ${error.message} จะลองใหม่`); return offline(); }
      if (auto) log(`เชื่อมต่อ ${name} อัตโนมัติไม่สำเร็จ: ${error.message}`);
      say(`เชื่อม ${name} ไม่สำเร็จ: ${error.message}`, false);
    })
    .finally(() => { linking.delete(url); hub.emit("change"); });
}

/**
 * When the worker starts: opens the allow page of every app listed and switched on but not connected, all at once
 * (signed in already, each takes one click), and of any app whose key turns out revoked (once a run). The apps
 * cannot be reached right after signing in to the computer, before the network is up: tried again every minute.
 * Off with the "เชื่อมต่ออัตโนมัติ" setting. open: how a page is opened (tests).
 */
export function startAutoConnect({ delay = 3000, retryMs = 60_000, open } = {}) {
  const tried = new Set();
  const revoked = new Set();
  const attempt = (url, left = 10) => {
    const config = readConfig();
    const app = config.connections.find((c) => c.url === url);
    if (!autoConnects(config) || !app?.enabled || linking.has(url)) return;
    if (!tried.has(url)) log(`เชื่อมต่อ ${app.name} อัตโนมัติ: เปิดหน้าอนุญาตในเบราว์เซอร์ (กด “อนุญาต”)`);
    tried.add(url);
    connect(url, { auto: true, open, offline: () => left > 1 && setTimeout(() => attempt(url, left - 1), retryMs).unref() });
  };
  setTimeout(() => { for (const c of readConfig().connections) if (!c.token) attempt(c.url); }, delay).unref();
  hub.on("revoked", (url) => { if (!revoked.has(url)) { revoked.add(url); tried.delete(url); attempt(url); } });
}

async function act(body) {
  const config = readConfig();
  const app = config.connections.find((c) => c.url === body.url);
  switch (body.do) {
    case "pause": setSettings({ paused: true }); log("หยุดรับงานชั่วคราวจากหน้าสถานะ"); return say("หยุดรับงานแล้ว งานจะไปใช้ API จนกว่าจะเปิดรับอีกครั้ง");
    case "resume": setSettings({ paused: false }); log("เปิดรับงานอีกครั้ง"); return say("เปิดรับงานแล้ว");
    case "concurrency": setSettings({ concurrency: body.value }); return say(`ทำพร้อมกันได้ ${concurrencyOf(readConfig())} งาน`);
    case "enable": {
      if (!app) throw new Error("ไม่พบระบบนี้");
      updateConnection(app.url, { enabled: Boolean(body.value) });
      if (body.value && !app.token) return connect(app.url);
      return say(`${app.name}: ${body.value ? "เปิดรับงาน" : app.token ? "ปิดไว้ (งานของระบบนี้ไปใช้ API)" : "ปิดไว้ (ไม่เชื่อมต่อเองตอนเปิด worker)"}`);
    }
    case "autoconnect": setSettings({ autoConnect: Boolean(body.value) }); return say(body.value ? "จะเชื่อมทุกระบบที่ยังไม่ได้เชื่อมเองทุกครั้งที่เปิด worker" : "ปิดการเชื่อมต่ออัตโนมัติแล้ว (กดเชื่อมต่อเองได้)");
    case "connect": if (!app) throw new Error("ไม่พบระบบนี้"); return connect(app.url);
    case "poll": {
      if (!app) throw new Error("ไม่พบระบบนี้");
      const seconds = parseInterval(String(body.value));
      if (!seconds) throw new Error("ช่วงเวลาต้องอยู่ระหว่าง 5 วินาที ถึง 1 วัน");
      updateConnection(app.url, { pollSeconds: seconds });
      return say(`${app.name}: ถามหางานทุก ${intervalText(seconds)}${seconds >= 60 ? " (งานที่ส่งมาจะเริ่มช้าสุดตามนี้)" : ""}`);
    }
    case "poll-now": {
      if (!app) throw new Error("ไม่พบระบบนี้");
      if (!hub.pollNow(app.url)) throw new Error(`${app.name}: ยังไม่ได้เชื่อม หรือปิดรับงานอยู่`);
      return say(`กำลังถามหางานจาก ${app.name}…`);
    }
    case "retry-limit": {
      // one app, or (no url) every app paused for the plan's limit
      if (body.url && !app) throw new Error("ไม่พบระบบนี้");
      const asked = (app ? [app] : readConfig().connections).filter((c) => hub.retryLimit(c.url));
      if (!asked.length) throw new Error(app ? `${app.name}: ไม่ได้พักเพราะโควตาอยู่` : "ไม่มีระบบไหนพักเพราะโควตาอยู่");
      return say(`กำลังให้ ${asked.map((c) => c.name).join(", ")} ส่งงานต่อ… (ถ้าโควตายังไม่กลับมา จะพักใหม่เอง)`);
    }
    case "remove": {
      if (!app) throw new Error("ไม่พบระบบนี้");
      removeConnection(app.url);
      return say(`ลบ ${app.name} แล้ว${app.token ? " (ควรกดยกเลิกเครื่องนี้ในเมนูของระบบนั้นด้วย)" : ""}`);
    }
    case "add": {
      const text = String(body.value || "").trim();
      if (text.startsWith("hdw1.")) {
        const parsed = parseKey(text);
        await call(parsed, "poll", { free: 0, running: [], info: { name: hostname(), worker: VERSION, protocol: PROTOCOL, engines: "" } });
        const { entry } = addConnection(parsed);
        return say(`เชื่อมกับ ${entry.name} ด้วยคีย์แล้ว`);
      }
      const url = endpointOf(text);
      const found = await discover(url);
      if (!config.connections.some((c) => c.url === url)) addConnection({ url, token: "", name: found.name });
      return connect(url);
    }
    case "login": {
      const e = hub.engines[body.engine];
      const args = ENGINES[body.engine]?.LOGIN;
      if (!e?.bin) throw new Error("ยังไม่ได้ติดตั้ง");
      if (!args) throw new Error(`${e.label} ไม่ต้องล็อกอิน`);
      const [file, argv] = command(e.bin, args);
      const manual = terminal(`Sign in ${e.label}`, file, argv);
      return say(manual || `เปิดหน้าต่างล็อกอิน ${e.label} แล้ว ทำตามในหน้าต่างนั้น เสร็จแล้วกด “ตรวจใหม่”`);
    }
    case "engine": {
      const e = hub.engines[body.engine];
      if (!e) throw new Error("ไม่รู้จัก AI ตัวนี้");
      const now = new Set(enginesOf(config) || Object.keys(ENGINES));
      if (body.value) now.add(e.id); else now.delete(e.id);
      setSettings({ engines: Object.keys(ENGINES).filter((id) => now.has(id)) });
      hub.redetect();
      return say(body.value ? `ใช้ ${e.label} บนเครื่องนี้${e.bin ? "" : " (ยังไม่ได้ติดตั้ง: กด “ติดตั้ง”)"}` : `ไม่ใช้ ${e.label} บนเครื่องนี้แล้ว`);
    }
    case "default": {
      const kind = ["text", "image", "video"].includes(body.kind) ? body.kind : "";
      const engine = String(body.engine || "");
      if (!kind || (engine && !ENGINES[engine])) throw new Error("ตั้งค่าเริ่มต้นไม่ได้: ประเภทงานหรือ AI ไม่ถูกต้อง");
      const saved = defaultsOf(setSettings({ default: { kind, engine, model: body.model || "" } }))[kind];
      const what = { text: "งานข้อความ", image: "งานรูป", video: "งานวิดีโอ" }[kind];
      return say(saved.engine ? `${what}ที่แอปไม่ระบุ AI จะใช้ ${ENGINES[saved.engine].LABEL} • ${saved.model || "โมเดลเริ่มต้นของ AI"}` : `${what}ที่แอปไม่ระบุ AI จะใช้ AI ตัวแรกที่พร้อม`);
    }
    case "install-engine":
    case "update-engine": {
      const e = hub.engines[body.engine];
      if (!e) throw new Error("ไม่รู้จัก AI ตัวนี้");
      const bin = body.do === "update-engine" ? e.bin : "";
      installOrUpdate(e.id, { bin, open: openBrowser })
        .then((line) => say(line), (error) => say(error.message, false))
        .finally(() => { hub.redetect(); checkLatest({ force: true }).then(() => hub.emit("change")); });
      return say(runsItself(ENGINES[e.id], Boolean(bin)) ? `กำลัง${bin ? "อัปเดต" : "ติดตั้ง"} ${e.label}… (ใช้เวลาสักครู่)` : `${e.label}: เปิดหน้าดาวน์โหลด`);
    }
    case "check-engines": await checkLatest({ force: true }); hub.redetect(); return say("ตรวจ AI ทุกตัวและเวอร์ชันล่าสุดแล้ว");
    case "clear-job": { if (!clearJob(String(body.key || ""))) throw new Error("ไม่พบงานนี้ (อาจถูกล้างไปแล้ว)"); return say("ลบงานออกจากประวัติแล้ว"); }
    case "clear-jobs": { const n = clearAllJobs(); log(`ล้างประวัติงานทั้งหมดจากหน้าสถานะ (${n} งาน)`); return say(n ? `ล้างประวัติงานแล้ว ${n} งาน` : "ไม่มีประวัติงานให้ล้าง"); }
    case "redetect": hub.redetect(); return say("ตรวจ AI บนเครื่องนี้ใหม่แล้ว");
    case "landsmaps": {
      if (body.value && !findBrowser()) throw new Error("ต้องมี Chrome หรือ Edge บนเครื่องนี้ก่อน");
      setSettings({ landsmaps: Boolean(body.value) });
      log(body.value ? "เปิดรับงานค้นโฉนดบน LandsMaps" : "ปิดรับงานค้นโฉนดบน LandsMaps");
      return say(body.value ? "เครื่องนี้รับงานค้นโฉนดบน LandsMaps แล้ว" : "ไม่รับงานค้นโฉนดแล้ว");
    }
    case "check-update": return say(await checkNow());
    case "update-now": return say(await checkNow({ apply: true }));
    case "autoupdate": setSettings({ autoUpdate: Boolean(body.value) }); return say(body.value ? "อัปเดตอัตโนมัติเมื่อมีเวอร์ชันใหม่" : "ปิดอัปเดตอัตโนมัติแล้ว (กดอัปเดตเองในหน้านี้ได้)");
    case "autostart": {
      if (body.value) say(await install({ start: false }));
      else { await uninstall({ stop: false }); say("จะไม่เปิดเองตอนเปิดเครื่องแล้ว"); }
      return refreshAutostart();
    }
    case "quit": setTimeout(() => hub.quit?.(), 200); return say("กำลังปิด worker");
    case "uninstall": {
      // the jobs end first (their folder is in the data folder), then nothing writes there again
      for (const run of hub.running.values()) run?.kill?.("ถอนการติดตั้ง worker");
      await new Promise((done) => setTimeout(done, 1500));
      stopLogging();
      const lines = await uninstallAll({ self: true, keepData: Boolean(body.value) });
      hub.emit("quit");
      setTimeout(() => { forgetService(); process.exit(0); }, 1000);
      return say(lines.join(" • "));
    }
    default: throw new Error("ไม่รู้จักคำสั่ง");
  }
}

/** Starts the status page and writes its address to ui.json. Resolves the address (with its secret). */
let running = null;
/** Stops the status page (tests). */
export const stopUi = () => running?.close();

export function startUi({ port = Number(process.env.HOMEDAY_AI_WORKER_UI_PORT) || 47815 } = {}) {
  ensureHome();
  refreshAutostart();
  if (!process.env.HOMEDAY_AI_WORKER_OFFLINE) {
    checkLatest().then(() => hub.emit("change"));
    setInterval(() => checkLatest().then(() => hub.emit("change")), 6 * 60 * 60_000).unref();
  }
  const token = randomBytes(24).toString("base64url");
  return new Promise((resolve, reject) => {
    let at = port;
    const server = createServer(async (req, res) => {
      const self = `127.0.0.1:${server.address().port}`;
      const send = (status, type, data, headers = {}) => { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...headers }); res.end(data); };
      if (![self, `localhost:${server.address().port}`].includes(req.headers.host || "")) return send(403, "text/plain", "forbidden");
      const url = new URL(req.url, `http://${self}`);
      const cookie = /(?:^|;\s*)hdw_ui=([\w-]+)/.exec(req.headers.cookie || "")?.[1];
      if (url.pathname === "/" && url.searchParams.get("t") === token) return send(302, "text/plain", "", { Location: "/", "Set-Cookie": `hdw_ui=${token}; HttpOnly; SameSite=Strict; Path=/` });
      if (cookie !== token) return send(401, "text/html; charset=utf-8", '<meta charset="utf-8"><p style="font-family:system-ui;padding:40px">เปิดหน้านี้จากไอคอน Homeday AI Worker ที่มุมจอ หรือรัน <code>homeday-ai-worker open</code></p>');
      if (req.method === "GET" && url.pathname === "/") return send(200, "text/html; charset=utf-8", PAGE);
      if (req.method === "GET" && url.pathname === "/api/state") return send(200, "application/json", JSON.stringify(stateOf()));
      if (req.method === "POST" && url.pathname === "/api/action") {
        if (req.headers["x-hdw-ui"] !== "1" || (req.headers.origin && req.headers.origin !== `http://${self}`)) return send(403, "text/plain", "forbidden");
        let raw = "";
        for await (const chunk of req) { raw += chunk; if (raw.length > 20_000) break; }
        try {
          await act(JSON.parse(raw || "{}"));
          hub.emit("change");
          return send(200, "application/json", JSON.stringify({ ok: true, state: stateOf() }));
        } catch (error) {
          say(error.message, false);
          return send(200, "application/json", JSON.stringify({ ok: false, error: error.message, state: stateOf() }));
        }
      }
      return send(404, "text/plain", "not found");
    });
    server.on("error", (error) => {
      if (error.code === "EADDRINUSE" && at < port + 20) { at += 1; server.listen(at, "127.0.0.1"); return; }
      reject(error);
    });
    running = server;
    server.listen(at, "127.0.0.1", () => {
      const p = server.address().port;
      writeFileSync(UI_FILE, JSON.stringify({ port: p, token, pid: process.pid }), { mode: 0o600 });
      resolve(`http://127.0.0.1:${p}/?t=${token}`);
    });
  });
}

export const openUi = (address) => openBrowser(address);
