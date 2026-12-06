#!/usr/bin/env node
/*
 * homeday-ai-worker: runs the AI requests of Homeday's apps on this computer with your own Claude / ChatGPT plan.
 *
 *   homeday-ai-worker open             the status page: engines, apps, jobs, settings (starts the worker if needed)
 *   homeday-ai-worker connect <addr>   connect an app by signing in on it in the browser (e.g. my.homeday.co.th)
 *   homeday-ai-worker add <key>        connect an app with a key from its "Homeday AI Worker" menu
 *   homeday-ai-worker list             the apps on this computer
 *   homeday-ai-worker remove <n>       remove one (number from list, name or address)
 *   homeday-ai-worker status           engines found, sign-in, each app's answer, auto-start
 *   homeday-ai-worker tray             run with the icon by the clock (Windows) and the status page
 *   homeday-ai-worker run              run in this window (Ctrl+C stops), with the status page
 *   homeday-ai-worker install          start at every sign-in (and now), with a Start menu entry
 *   homeday-ai-worker uninstall        stop doing that
 *   homeday-ai-worker logs [lines]     the end of the log
 */
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { call } from "../src/client.mjs";
import { addConnection, readConfig, removeConnection, setSettings } from "../src/config.mjs";
import { detect } from "../src/engines/index.mjs";
import { parseKey } from "../src/key.mjs";
import { host, setQuiet } from "../src/log.mjs";
import { CONFIG, LOG, PROTOCOL, VERSION } from "../src/paths.mjs";
import { linkViaBrowser, openBrowser } from "../src/link.mjs";
import { install, installed, uninstall } from "../src/service.mjs";
import { startTray } from "../src/tray.mjs";
import { startUi, uiAddress } from "../src/ui.mjs";
import { hub, runningPid, startWorker } from "../src/worker.mjs";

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

/** The worker with its status page, and (tray) its icon. A second start only opens the running one's page. */
async function serve({ tray }) {
  const wantsOpen = args.includes("--open");
  if (runningPid()) {
    const address = uiAddress();
    if (wantsOpen || !tray) { if (address) openBrowser(address); say(address ? "worker ทำงานอยู่แล้ว เปิดหน้าสถานะให้" : "worker ทำงานอยู่แล้ว"); }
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
  if (address && !tray) say(`หน้าสถานะ: ${address}`);
  if (wantsOpen || first || (tray && !shown)) open();
  await working;
}

async function main() {
  if (command === "run") return serve({ tray: false });
  if (command === "tray") return serve({ tray: true });
  if (command === "open") {
    const address = uiAddress();
    if (address) { openBrowser(address); return say("เปิดหน้าสถานะแล้ว"); }
    say("worker ยังไม่ได้ทำงาน: กำลังเปิด (ปิดหน้าต่างนี้ได้ถ้าติดตั้งให้เปิดเองไว้แล้ว ให้ใช้เมนู Start › Homeday AI Worker แทน)");
    args.push("--open");
    return serve({ tray: true });
  }
  if (command === "connect") {
    const address = args.join(" ").trim();
    if (!address) return say("ใช้: homeday-ai-worker connect <ที่อยู่ระบบ เช่น my.homeday.co.th>");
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
    return say(...(paused ? ["(หยุดรับงานชั่วคราวอยู่)"] : []), ...connections.map((c, i) => `${i + 1}. ${c.name} • ${c.url} • ${!c.token ? "ยังไม่ได้เชื่อม (connect)" : c.enabled ? "เชื่อมแล้ว" : "ปิดไว้"}`));
  }
  if (command === "remove") {
    const gone = removeConnection(args.join(" ").trim());
    return say(gone ? `เลิกเชื่อมกับ ${gone.name} แล้ว (ควรกดยกเลิกเครื่องนี้ในเมนูของระบบด้วย)` : "ไม่พบ ดูหมายเลขจาก homeday-ai-worker list");
  }
  if (command === "status") {
    setQuiet(true);
    const engines = detect();
    const pid = runningPid();
    const auto = installed();
    say(`Homeday AI Worker ${VERSION} • ${pid ? `ทำงานอยู่ (pid ${pid})` : "ไม่ได้ทำงาน"}${auto === null ? "" : auto ? " • เปิดเองตอนล็อกอิน" : " • ยังไม่ได้ตั้งให้เปิดเอง (install)"}`, "");
    for (const e of Object.values(engines)) {
      say(`${e.label}: ${!e.bin ? "ไม่ได้ติดตั้ง" : e.ready ? `พร้อม • ${e.status.version}${e.status.plan ? ` • ${e.status.plan}` : ""}` : `ยังไม่ได้ล็อกอิน (รัน ${e.status?.login || "login"})`}`);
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
  if (command === "install") return say(install(), `บันทึกการทำงาน: ${LOG}`);
  if (command === "uninstall") return say(uninstall());
  if (command === "logs") {
    if (!existsSync(LOG)) return say("ยังไม่มีบันทึก");
    const lines = readFileSync(LOG, "utf8").trimEnd().split(/\r?\n/);
    return say(...lines.slice(-Math.max(1, Number(args[0]) || 40)));
  }
  if (command === "--version" || command === "version") return say(VERSION);
  say(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n\/\*\n?/, "").replace(/^ \* ?/gm, "").trim());
}

main().catch((error) => { console.error(error.message || error); process.exit(1); });
