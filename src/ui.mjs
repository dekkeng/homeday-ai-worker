import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { call } from "./client.mjs";
import { addConnection, concurrencyOf, readConfig, removeConnection, setSettings, updateConnection } from "./config.mjs";
import { command, withoutKeys } from "./engines/common.mjs";
import { parseKey } from "./key.mjs";
import { discover, endpointOf, linkViaBrowser, openBrowser } from "./link.mjs";
import { host, log } from "./log.mjs";
import { HOME, LOG, PROTOCOL, VERSION, ensureHome } from "./paths.mjs";
import { install, installed, uninstall } from "./service.mjs";
import { hub } from "./worker.mjs";
import { PAGE } from "./ui-page.mjs";

/*
 * The status page: a small web page served by the running worker on 127.0.0.1 only, opened from the tray icon or
 * `homeday-ai-worker open`. It shows the engines and their sign-in, each app and its answer, the jobs, and the log,
 * and changes the settings. Nothing outside this computer can reach it, and a page from another site cannot drive
 * it: the Host must be this address, every call needs the session cookie set from the secret in ui.json, and
 * changes need a custom header (which a cross-site page cannot send without a preflight this server never allows).
 */

export const UI_FILE = join(HOME, "ui.json");
const ENGINE_PACKAGES = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };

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
    autostart,
    platform: process.platform,
    engines: Object.values(hub.engines).map((e) => ({
      id: e.id, label: e.label, installed: Boolean(e.bin), ready: e.ready, version: e.status?.version || "", plan: e.status?.plan || "",
      account: e.status?.account || "", warning: e.status?.warning || "",
    })),
    apps: config.connections.map((c) => {
      const seen = hub.apps.get(c.url);
      return {
        url: c.url, name: c.name, host: host(c.url), connected: Boolean(c.token), enabled: c.enabled, linking: linking.has(c.url),
        status: !c.token ? "new" : config.paused || !c.enabled ? "off" : seen?.status || "waiting", message: seen?.message || "",
        lastOkAt: seen?.lastOkAt || 0, limitedUntil: seen?.limitedUntil || null,
        running: [...hub.running.values()].filter((r) => r && r.app === c.name).length,
      };
    }),
    running: [...hub.running.values()].filter(Boolean).map(({ kill: _kill, ...r }) => r),
    recent: hub.recent.slice(0, 20),
    notice: notice && Date.now() - notice.at < 15_000 ? notice : null,
    log: logTail(),
  };
}

/** Signs in on an app in the browser and connects it (in the background; the page shows the result). */
function connect(url) {
  if (linking.has(url)) return;
  linking.set(url, Date.now());
  say("เปิดเบราว์เซอร์แล้ว: ล็อกอินในระบบนั้น (ถ้ายังไม่ได้ล็อกอิน) แล้วกด “อนุญาต”");
  linkViaBrowser(url)
    .then((entry) => say(`เชื่อมกับ ${entry.name} แล้ว${entry.account ? ` (บัญชี ${entry.account})` : ""}`))
    .catch((error) => say(`เชื่อม ${host(url)} ไม่สำเร็จ: ${error.message}`, false))
    .finally(() => { linking.delete(url); hub.emit("change"); });
}

async function act(body) {
  const config = readConfig();
  const app = config.connections.find((c) => c.url === body.url);
  switch (body.do) {
    case "pause": setSettings({ paused: true }); log("หยุดรับงานชั่วคราวจากหน้าสถานะ"); return say("หยุดรับงานแล้ว งานจะไปใช้ API จนกว่าจะเปิดรับอีกครั้ง");
    case "resume": setSettings({ paused: false }); log("เปิดรับงานอีกครั้ง"); return say("เปิดรับงานแล้ว");
    case "concurrency": setSettings({ concurrency: body.value }); return say(`ทำพร้อมกันได้ ${concurrencyOf(readConfig())} งาน`);
    case "enable": if (!app) throw new Error("ไม่พบระบบนี้"); updateConnection(app.url, { enabled: Boolean(body.value) }); return say(`${app.name}: ${body.value ? "เปิดรับงาน" : "ปิดไว้ (งานของระบบนี้ไปใช้ API)"}`);
    case "connect": if (!app) throw new Error("ไม่พบระบบนี้"); return connect(app.url);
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
      if (!e?.bin) throw new Error("ยังไม่ได้ติดตั้ง");
      const [file, args] = command(e.bin, body.engine === "claude" ? ["auth", "login", "--claudeai"] : ["login"]);
      const manual = terminal(`Sign in ${e.label}`, file, args);
      return say(manual || `เปิดหน้าต่างล็อกอิน ${e.label} แล้ว ทำตามในหน้าต่างนั้น เสร็จแล้วกด “ตรวจใหม่”`);
    }
    case "install-engine": {
      const pkg = ENGINE_PACKAGES[body.engine];
      if (!pkg) throw new Error("ไม่รู้จัก");
      const manual = terminal("Install", process.platform === "win32" ? "npm.cmd" : "npm", ["install", "-g", pkg]);
      return say(manual || "เปิดหน้าต่างติดตั้งแล้ว เสร็จแล้วกด “ล็อกอิน” และ “ตรวจใหม่”");
    }
    case "redetect": hub.redetect(); return say("ตรวจ Claude Code และ Codex ใหม่แล้ว");
    case "autostart": {
      if (body.value) say(install({ start: false }));
      else { uninstall({ stop: false }); say("จะไม่เปิดเองตอนเปิดเครื่องแล้ว"); }
      return refreshAutostart();
    }
    case "quit": setTimeout(() => hub.quit?.(), 200); return say("กำลังปิด worker");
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
