#!/usr/bin/env node
/*
 * homeday-ai-worker: runs the AI requests of web apps on this computer with your own AI plans (Claude, ChatGPT,
 * Antigravity, Gemini, Copilot) or local models (Ollama).
 *
 *   homeday-ai-worker open             the status page: engines, apps, jobs, settings (starts the worker if needed)
 *   homeday-ai-worker connect <addr>   connect an app by signing in on it in the browser (e.g. app.example.com)
 *   homeday-ai-worker add <key>        connect an app with a key (hdw1.…) the app made
 *   homeday-ai-worker engines [ids]    the AIs this computer uses: claude,codex,antigravity,gemini,copilot,ollama (no ids: list)
 *   homeday-ai-worker default [text|image|video] [ai|auto] [model]
 *                                      the AI and model a job of that kind runs on when its app names no AI (no args: list)
 *   homeday-ai-worker poll <n> <every>  how often to ask that app for work: 10s (default) … 5m, 1h, 1d
 *   homeday-ai-worker retry [n]        the plan's limit came back early: take work again now (no n: every paused app)
 *   homeday-ai-worker list             the apps on this computer
 *   homeday-ai-worker remove <n>       remove one (number from list, name or address)
 *   homeday-ai-worker status           engines found, sign-in, each app's answer, auto-start
 *   homeday-ai-worker tray             run with the icon by the clock (Windows) and the status page
 *   homeday-ai-worker run              run in this window (Ctrl+C stops), with the status page
 *   homeday-ai-worker install          start at every sign-in (and now), with a Start menu / Applications entry
 *   homeday-ai-worker uninstall        remove it from this computer: the running worker, starting at sign-in, the
 *                                      command, its data and connections (--keep-data keeps them)
 *   homeday-ai-worker logs [lines]     the end of the log
 *   homeday-ai-worker update [--check] update to the latest release now (the running worker does it by itself)
 */
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { call } from "../src/client.mjs";
import { addConnection, defaultsOf, enginesOf, intervalText, parseInterval, pollSecondsOf, readConfig, removeConnection, setSettings, updateConnection } from "../src/config.mjs";
import { detect, ENGINES } from "../src/engines/index.mjs";
import { parseKey } from "../src/key.mjs";
import { host, log, setQuiet } from "../src/log.mjs";
import { BIN, CONFIG, LOG, PROTOCOL, ROOT, VERSION } from "../src/paths.mjs";
import { linkViaBrowser, openBrowser } from "../src/link.mjs";
import { install, installed, registered } from "../src/service.mjs";
import { uninstallAll } from "../src/uninstall.mjs";
import { startTray } from "../src/tray.mjs";
import { UI_FILE, startAutoConnect, startUi, uiAddress } from "../src/ui.mjs";
import { install as installRelease, isDev, latestRelease, newer } from "../src/update.mjs";
import { hub, runningPid, startWorker } from "../src/worker.mjs";
import { acquire, holder, me, runningElsewhere } from "../src/instance.mjs";

const [command = "help", ...args] = process.argv.slice(2);
const say = (...lines) => console.log(lines.join("\n"));

/** Asks an app once (taking no work) and says how it answered. */
async function check(connection) {
  try {
    const reply = await call(connection, "poll", { free: 0, running: [], info: { name: hostname(), worker: VERSION, protocol: PROTOCOL, engines: "" } });
    return reply.status === "active" ? "✓ เชื่อมได้" : `สถานะ ${reply.status}`;
  } catch (error) {
    return error.revoked ? "✗ คีย์ถูกยกเลิกหรือไม่ถูกต้อง" : `✗ ติดต่อไม่ได้ (${error.message})`;
  }
}

/**
 * The worker with its status page, and (tray) its icon. One per computer (src/instance.mjs): a second start, even
 * at the same moment, only opens the running one's page (when it is this user's) and ends.
 */
async function serve({ tray }) {
  const wantsOpen = args.includes("--open");
  const got = await acquire();
  if (!got.ok) {
    const address = got.holder.user === me() ? uiAddress() : null;
    if (wantsOpen || !tray) { if (address) openBrowser(address); say(address ? "worker ทำงานอยู่แล้ว (เปิดได้เครื่องละตัว) เปิดหน้าสถานะให้" : runningElsewhere(got.holder)); }
    log(`เปิดซ้อนไม่ได้: ${runningElsewhere(got.holder)}`);
    return;
  }
  const first = readConfig().fresh;
  const working = startWorker();
  const address = await startUi().catch((error) => { console.error(`เปิดหน้าสถานะไม่ได้: ${error.message}`); return null; });
  const open = () => address && openBrowser(address);
  const shown = tray && startTray({
    open,
    toggle: () => setSettings({ paused: !readConfig().paused }) && hub.emit("change"),
    quit: () => hub.quit?.(),
  });
  if (address) startAutoConnect();
  if (address && !tray) say(`หน้าสถานะ: ${address}`);
  // no icon on macOS / Linux: the page opens on the first run and when asked (homeday-ai-worker open, the menu entry)
  if (wantsOpen || first || (tray && !shown && process.platform === "win32")) open();
  await working;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Asks the running worker to do something through its status page (same secret and header the page uses). */
async function askRunning(body) {
  const { port, token } = JSON.parse(readFileSync(UI_FILE, "utf8"));
  const response = await fetch(`http://127.0.0.1:${port}/api/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hdw-UI": "1", Cookie: `hdw_ui=${token}` },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(data.error);
  return data.state?.notice?.text || "ส่งคำสั่งแล้ว";
}

/** After an update: the old worker is ending; start the new code once it is gone, the same way it was started. */
async function afterUpdate(oldPid) {
  for (let i = 0; i < 120 && oldPid && alive(oldPid); i++) await sleep(500);
  await sleep(1500);
  if (await holder()) return;
  try {
    if (registered()) { log(`เปิด worker เวอร์ชัน ${VERSION}: ${await install()}`); return; }
  } catch (error) {
    log(`ตั้งให้เปิดเองใหม่ไม่ได้ (${error.message}) เปิดตรงๆ แทน`);
  }
  spawn(process.execPath, [BIN, "tray"], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true }).unref();
  log(`เปิด worker เวอร์ชัน ${VERSION} แล้ว`);
}

async function update() {
  const release = await latestRelease();
  if (!newer(release.version, VERSION)) return say(`เป็นเวอร์ชันล่าสุดแล้ว (v${VERSION})`);
  say(`มีเวอร์ชันใหม่ v${release.version} (ตอนนี้ v${VERSION})${release.page ? ` • ${release.page}` : ""}`);
  if (args.includes("--check")) return;
  if (isDev()) return say("โฟลเดอร์นี้เป็น git checkout: อัปเดตด้วย git pull");
  const running = await holder();
  if (running && uiAddress()) return say(await askRunning({ do: "update-now" }));
  if (running) return say("worker ทำงานอยู่ (ไม่มีหน้าสถานะ): ปิดก่อนแล้วรันคำสั่งนี้อีกครั้ง");
  say("กำลังดาวน์โหลดและตรวจ…");
  await installRelease(release);
  return say(`อัปเดตเป็น v${release.version} แล้ว`);
}

async function main() {
  if (command === "run") return serve({ tray: false });
  if (command === "tray") return serve({ tray: true });
  if (command === "open") {
    const address = (await holder()) ? uiAddress() : null;
    if (address) { openBrowser(address); return say("เปิดหน้าสถานะแล้ว"); }
    say("worker ยังไม่ได้ทำงาน: กำลังเปิด (ปิดหน้าต่างนี้ได้ถ้าติดตั้งให้เปิดเองไว้แล้ว ให้ใช้เมนู Start › Homeday AI Worker แทน)");
    args.push("--open");
    return serve({ tray: true });
  }
  if (command === "connect") {
    const address = args.join(" ").trim();
    if (!address) return say("ใช้: homeday-ai-worker connect <ที่อยู่ระบบ เช่น app.example.com>");
    say("เปิดเบราว์เซอร์แล้ว: ล็อกอินในระบบนั้น แล้วกด “อนุญาต” (รอได้ 10 นาที)");
    const entry = await linkViaBrowser(address);
    return say(`เชื่อมกับ ${entry.name} แล้ว${entry.account ? ` (บัญชี ${entry.account})` : ""}${runningPid() ? "" : " • เริ่ม worker ด้วย homeday-ai-worker open"}`);
  }
  if (command === "add") {
    const key = args.join("").trim();
    if (!key) return say("ใช้: homeday-ai-worker add <คีย์จากเมนู Homeday AI Worker ในระบบ>");
    const parsed = parseKey(key);
    const answer = await check(parsed);
    if (answer.startsWith("✗")) { say(`${parsed.name || host(parsed.url)}: ${answer}`, "ยังไม่ได้บันทึก"); process.exitCode = 1; return; }
    const { entry, replaced } = addConnection(parsed);
    say(`${replaced ? "เปลี่ยนคีย์ของ" : "เชื่อมกับ"} ${entry.name} แล้ว (${host(entry.url)}) ${answer}`);
    if (!runningPid()) say("worker ยังไม่ได้ทำงาน: รัน homeday-ai-worker install ให้เปิดเองทุกครั้งที่เปิดเครื่อง หรือ homeday-ai-worker open");
    else say("worker ที่ทำงานอยู่จะเริ่มรับงานจากระบบนี้ภายในไม่กี่วินาที");
    return;
  }
  if (command === "list") {
    const { connections, paused } = readConfig();
    if (!connections.length) return say("ยังไม่มีระบบ: homeday-ai-worker connect <ที่อยู่ระบบ>");
    return say(...(paused ? ["(หยุดรับงานชั่วคราวอยู่)"] : []), ...connections.map((c, i) => `${i + 1}. ${c.name} • ${c.url} • ${!c.token ? "ยังไม่ได้เชื่อม (connect)" : c.enabled ? "เชื่อมแล้ว" : "ปิดไว้"} • ถามหางานทุก ${intervalText(pollSecondsOf(c))}`));
  }
  if (command === "engines") {
    const ids = args.join(",").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const unknown = ids.filter((id) => !ENGINES[id]);
    if (unknown.length) return say(`ไม่รู้จัก: ${unknown.join(", ")} (มี ${Object.keys(ENGINES).join(", ")})`);
    if (ids.length) setSettings({ engines: ids });
    const on = enginesOf(readConfig()) || Object.keys(ENGINES);
    return say(`AI ที่ใช้บนเครื่องนี้: ${on.map((id) => ENGINES[id]?.LABEL || id).join(", ")}`);
  }
  if (command === "default") {
    const [kind = "", id = "", model = ""] = args.map((a) => a.trim());
    const names = { text: "งานข้อความ", image: "งานรูป", video: "งานวิดีโอ" };
    const show = () => say("เมื่อแอปไม่ระบุ AI:", ...Object.entries(defaultsOf(readConfig())).map(([k, d]) =>
      `  ${names[k]} (${k}): ${d.engine ? `${ENGINES[d.engine]?.LABEL || d.engine} • ${d.model || "โมเดลเริ่มต้นของ AI"}` : "อัตโนมัติ (AI ตัวแรกที่พร้อม)"}`));
    if (!kind) return show();
    if (!names[kind] || !id) return say("ใช้: homeday-ai-worker default <text|image|video> <ai|auto> [โมเดล]   เช่น default text claude opus, default image codex");
    const engine = id.toLowerCase() === "auto" ? "" : id.toLowerCase();
    if (engine && !ENGINES[engine]) return say(`ไม่รู้จัก: ${id} (มี ${Object.keys(ENGINES).join(", ")} หรือ auto)`);
    try { setSettings({ default: { kind, engine, model } }); } catch (error) { return say(error.message); }
    return show();
  }
  const appOf = (which) => {
    const { connections } = readConfig();
    const n = Number(which);
    return Number.isInteger(n) && n >= 1 ? connections[n - 1] : connections.find((c) => c.name === which || c.url === which || host(c.url) === which);
  };
  if (command === "retry") {
    const which = args.join(" ").trim();
    const app = which ? appOf(which) : null;
    if (which && !app) return say("ใช้: homeday-ai-worker retry [เลขจาก list | ชื่อ | ที่อยู่]   ไม่ใส่ = ทุกระบบที่พักเพราะโควตา");
    if (!runningPid()) return say("worker ยังไม่ได้ทำงาน: homeday-ai-worker open");
    try { return say(await askRunning({ do: "retry-limit", ...(app ? { url: app.url } : {}) })); } catch (error) { return say(error.message); }
  }
  if (command === "poll") {
    const [which = "", every = ""] = args.map((a) => a.trim());
    const app = appOf(which);
    if (!app) return say("ใช้: homeday-ai-worker poll <เลขจาก list | ชื่อ | ที่อยู่> <ทุกกี่วิ เช่น 10s, 5m, 1h, 1d>");
    if (!every) return say(`${app.name}: ถามหางานทุก ${intervalText(pollSecondsOf(app))}`);
    const seconds = parseInterval(every);
    if (!seconds) return say("ช่วงเวลาต้องอยู่ระหว่าง 5 วินาที ถึง 1 วัน เช่น 10s, 30s, 5m, 1h, 1d");
    updateConnection(app.url, { pollSeconds: seconds });
    return say(`${app.name}: ถามหางานทุก ${intervalText(seconds)} (worker ที่ทำงานอยู่ใช้ค่าใหม่ทันที)`);
  }
  if (command === "remove") {
    const gone = removeConnection(args.join(" ").trim());
    return say(gone ? `เลิกเชื่อมกับ ${gone.name} แล้ว (ควรกดยกเลิกเครื่องนี้ในเมนูของระบบด้วย)` : "ไม่พบ ดูหมายเลขจาก homeday-ai-worker list");
  }
  if (command === "status") {
    setQuiet(true);
    const engines = detect(enginesOf(readConfig()));
    const pid = (await holder())?.pid || 0;
    const auto = installed();
    say(`Homeday AI Worker ${VERSION} • ${pid ? `ทำงานอยู่ (pid ${pid})` : "ไม่ได้ทำงาน"}${auto === null ? "" : auto ? " • เปิดเองตอนล็อกอิน" : " • ยังไม่ได้ตั้งให้เปิดเอง (install)"}`, "");
    for (const e of Object.values(engines)) {
      say(`${e.label}: ${!e.on ? "ไม่ใช้" : !e.bin ? "ไม่ได้ติดตั้ง" : e.ready ? `พร้อม • ${e.status.version}${e.status.plan ? ` • ${e.status.plan}` : ""}` : `ยังไม่ได้ล็อกอิน (รัน ${e.status?.login || "login"})`}`);
      if (e.status?.warning) say(`  คำเตือน: ${e.status.warning}`);
    }
    const { connections, paused } = readConfig();
    say("", connections.length ? `ระบบ${paused ? " (หยุดรับงานชั่วคราวอยู่)" : ""}:` : "ยังไม่มีระบบ: homeday-ai-worker connect <ที่อยู่ระบบ>");
    for (const [i, c] of connections.entries()) say(`${i + 1}. ${c.name} (${host(c.url)}) ${!c.token ? "ยังไม่ได้เชื่อม" : !c.enabled ? "ปิดไว้" : await check(c)}`);
    const address = uiAddress();
    if (address) say("", "หน้าสถานะ: homeday-ai-worker open");
    say("", `ตั้งค่า: ${CONFIG}`, `บันทึก: ${LOG}`);
    return;
  }
  if (command === "install") return say(await install(), `บันทึกการทำงาน: ${LOG}`);
  if (command === "uninstall") return say(...(await uninstallAll({ keepData: args.includes("--keep-data") })));
  if (command === "logs") {
    if (!existsSync(LOG)) return say("ยังไม่มีบันทึก");
    const lines = readFileSync(LOG, "utf8").trimEnd().split(/\r?\n/);
    return say(...lines.slice(-Math.max(1, Number(args[0]) || 40)));
  }
  if (command === "update") return update();
  if (command === "after-update") return afterUpdate(Number(args[0]) || 0);
  if (command === "--version" || command === "version") return say(VERSION);
  say(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n\/\*\n?/, "").replace(/^ \* ?/gm, "").trim());
}

// exitCode, not exit(): exiting while fetch still holds a connection trips a libuv assertion on Windows (Node 23)
main().catch((error) => { console.error(error.message || error); process.exitCode = 1; setTimeout(() => process.exit(1), 3000).unref(); });
