import { catalogBusy, catalogSlot, runCatalog, runPublicCatalog } from "./catalog.mjs";
import { prepareFacebook } from "./rtc-facebook.mjs";
import { EventEmitter } from "node:events";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { call } from "./client.mjs";
import { chooseEngine, concurrencyOf, defaultsOf, enginesOf, ensureConfig, needsOf, pollSecondsOf, readConfig, workingConnections } from "./config.mjs";
import { ENGINES, detect } from "./engines/index.mjs";
import { lookupBusy, lookupOffer, runLookup, takesLookups } from "./landsmaps.mjs";
import { LIMIT_RE, resetTime } from "./limits.mjs";
import { addJob, housekeep } from "./history.mjs";
import { host, log } from "./log.mjs";
import { LOCK, PROTOCOL, VERSION, ensureHome } from "./paths.mjs";
import { draining, tick as updateTick, updater } from "./update.mjs";
import { acquire, runningElsewhere } from "./instance.mjs";

/** While a job of an app runs, the worker asks that app at least this often (its heartbeat and "stop" list). */
const BUSY_POLL_MS = 10_000;
/** How often to ask an app for work: its pollSeconds (HOMEDAY_AI_WORKER_POLL_MS overrides the default, for tests). */
const pollMsOf = (c) => (c.pollSeconds == null && Number(process.env.HOMEDAY_AI_WORKER_POLL_MS) > 0 ? Number(process.env.HOMEDAY_AI_WORKER_POLL_MS) : pollSecondsOf(c) * 1000);
const PROGRESS_MS = 2500;
const RUN_LIMIT_MS = 20 * 60_000;
const BLOCK_TYPES = new Set(["text", "image", "document"]);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * What the running worker knows, for the status page and the tray: the engines found, each app's last answer, the
 * jobs running (the jobs done are in history.mjs). Emits "change" when something worth showing changed.
 */
export const hub = Object.assign(new EventEmitter(), {
  startedAt: Date.now(),
  engines: {},
  /** url → { status: "active" | "limited" | "revoked" | "error", message, lastOkAt, limitedUntil } */
  apps: new Map(),
  running: new Map(),
  redetect: () => {},
  /** Asks this app for work at the next round, whatever its interval. */
  pollNow: (_url) => false,
  /** When the worker asks this app next (ms), 0 if not planned. */
  nextPoll: (_url) => 0,
  /** Asks this app, at once, to end its pause for the plan's limit (the limit came back early). false = it is not paused. */
  retryLimit: (_url) => false,
});
const changed = () => hub.emit("change");

/** The pid in the lock file, or 0: what this user's data folder says (instance.mjs holder() is the sure answer). */
export function runningPid() {
  try {
    const pid = Number(readFileSync(LOCK, "utf8"));
    if (!pid) return 0;
    process.kill(pid, 0);
    return pid;
  } catch {
    return 0;
  }
}

/** One worker per computer (instance.mjs), and its pid in the lock file for the commands that read it. */
async function takeLock() {
  const got = await acquire();
  if (!got.ok) { log(`${runningElsewhere(got.holder)}: ปิดตัวนี้`); process.exit(0); }
  if (got.warning) {
    log(got.warning);
    const pid = runningPid();
    if (pid && pid !== process.pid) { log(`มี worker ทำงานอยู่แล้ว (pid ${pid}) ปิดตัวนี้`); process.exit(0); }
  }
  ensureHome();
  writeFileSync(LOCK, String(process.pid));
  process.on("exit", () => { try { if (readFileSync(LOCK, "utf8") === String(process.pid)) rmSync(LOCK); } catch { /* ignore */ } });
}

/** An engine's models as one comma list for `info.models`: what it reports, then what it offers, at most 30 and 1900 characters. */
export function modelList(engine) {
  const names = [...new Set([...(engine.status?.models || []), ...(engine.choices || [])])].filter((m) => typeof m === "string" && m && !m.includes(",")).slice(0, 30);
  const out = [];
  for (const name of names) if ([...out, name].join(",").length <= 1900) out.push(name);
  return out.join(",");
}

/** What the worker tells each app about itself at every poll (PROTOCOL.md "info"). */
function infoOf(engines, concurrency) {
  const ready = Object.values(engines).filter((e) => e.ready);
  return {
    name: hostname(),
    worker: VERSION,
    protocol: PROTOCOL,
    engines: ready.map((e) => e.id).join(","),
    ...Object.fromEntries(ready.map((e) => [e.id, e.status.version])),
    plan: ready.map((e) => `${e.id}:${e.status.plan || "?"}`).join(" "),
    can: Object.fromEntries(ready.map((e) => [e.id, e.can.join(",")])),
    // the AI each kind of job runs on when its app names none: an app that sees this leaves the choice to the worker
    defaults: Object.fromEntries(Object.entries(defaultsOf(readConfig())).filter(([, d]) => d.engine).map(([kind, d]) => [kind, d.engine])),
    // the models each AI offers here (Claude Code's aliases, Codex's account list, Antigravity, Gemini, Copilot, Ollama's pulled models): the app can offer them
    models: Object.fromEntries(ready.map((e) => [e.id, modelList(e)]).filter(([, list]) => list)),
    concurrency,
    ...(takesLookups(readConfig()) ? { lookup: "landsmaps" } : {}),
    os: process.platform,
  };
}

/**
 * Runs one job on its engine and reports back to the app it came from: its text as it is written (progress, which
 * also says whether the app still wants it), then the answer or the error (finish).
 */
async function runJob(connection, job, engines, running, key) {
  const server = (action, body) => call(connection, action, body);
  const started = Date.now();
  const where = `${connection.name || host(connection.url)} #${job.id} ${job.label || ""}`.trim();
  // the app's AI and model, else the default set on this computer for the job's kind (config.mjs chooseEngine)
  const pick = chooseEngine(readConfig(), job, engines);
  const engineId = pick.engine;
  const engine = ENGINES[engineId];
  const found = engines[engineId];
  const kindName = { text: "ข้อความ", image: "รูป", video: "วิดีโอ" }[pick.kind];
  if (pick.from === "default") log(`  ${where}: ใช้ ${engine?.LABEL || engineId}${pick.model ? ` ${pick.model}` : ""} (ค่าเริ่มต้นงาน${kindName})`);
  if (pick.from === "first" && pick.skipped) log(`  ${where}: ค่าเริ่มต้นงาน${kindName} (${pick.skipped}) ทำงานนี้ไม่ได้ตอนนี้ ใช้ ${engine?.LABEL || engineId} แทน`);
  job = { ...job, engine: engineId, model: pick.model };
  let kill = null;
  let stopped = "";
  const app = connection.name || host(connection.url);
  running.set(key, { app, id: job.id, label: job.label || "", engine: engineId, model: job.model || "", startedAt: started, kill: (reason) => { stopped = reason; kill?.(reason); } });
  changed();
  let text = "";
  let sent = 0;
  const progress = setInterval(async () => {
    if (Date.now() - started > RUN_LIMIT_MS) { running.get(key)?.kill("ใช้เวลานานเกิน 20 นาที"); return; }
    if (text.length === sent) return;
    sent = text.length;
    const reply = await server("progress", { id: job.id, output: text }).catch(() => null);
    if (reply && reply.keep === false) running.get(key)?.kill("ระบบยกเลิกงานนี้แล้ว");
  }, PROGRESS_MS);
  let result;
  try {
    if (!engine || !found?.ready) throw new Error(`เครื่องนี้ใช้ ${engine?.LABEL || engineId} ไม่ได้ (ไม่ได้ติดตั้ง ปิดไว้ หรือยังไม่ได้ล็อกอิน)`);
    const want = needsOf(job);
    if (want.includes("video") && !engine.CAN.includes("video")) throw new Error(`${engine.LABEL} ทำวิดีโอไม่ได้ (ยังไม่มี AI ในเครื่องนี้ที่ทำวิดีโอได้)`);
    if (want.includes("image") && !engine.CAN.includes("image")) throw new Error(`${engine.LABEL} สร้างรูปไม่ได้: ใช้ AI ที่สร้างรูปได้ (เช่น codex)`);
    let input = null;
    if (job.input) {
      const reply = await server("input", { id: job.id });
      input = (Array.isArray(reply.content) ? reply.content : []).filter((block) => block && BLOCK_TYPES.has(block.type));
      if (!input.length) throw new Error("ไม่ได้รับไฟล์แนบของงานจากระบบ");
    }
    if (stopped) throw new Error(stopped);
    const facebook = job.label?.startsWith("Facebook · ค้นหา ")
      ? await prepareFacebook(connection, job, () => stopped) : null;
    if (stopped) throw new Error(stopped);
    if (facebook) {
      job = facebook.job;
      log(`RTC Facebook #${job.id} • Chrome อ่านได้ ${facebook.sources.length} โพสต์`);
    }
    result = await engine.runJob(found.bin, job, { input, onText: (t) => { text = t; }, register: (fn) => { kill = fn; if (stopped) fn(stopped); } });
    if (facebook) result.sources = facebook.sources;
  } catch (error) {
    result = { output: "", error: stopped || error?.message || String(error), detail: "", usage: {}, model: job.model || "", sources: [], searches: 0, images: [] };
  } finally {
    clearInterval(progress);
  }
  const failed = Boolean(result.error);
  const limited = failed && LIMIT_RE.test(`${result.error} ${result.detail || ""}`);
  const resetsAt = limited ? resetTime(`${result.error} ${result.detail || ""}`) : "";
  const usage = { ...(result.usage || {}), duration_ms: Date.now() - started, searches: result.searches, engine: engineId };
  await server("finish", {
    id: job.id,
    output: result.output,
    model: result.model,
    engine: engineId,
    usage,
    sources: result.sources.slice(0, 400),
    searches: result.searches,
    ...(result.images?.length ? { images: result.images } : {}),
    ...(failed ? { error: result.error.slice(0, 1500), limited, ...(resetsAt ? { resetsAt } : {}) } : {}),
  }).catch((error) => log(`ส่งผลงาน ${where} ไม่สำเร็จ: ${error.message}`));
  const seconds = Math.round((Date.now() - started) / 1000);
  addJob({ app, id: job.id, label: job.label || "", engine: engineId, model: result.model || job.model || "", at: started, seconds, ok: !failed, error: failed ? result.error.slice(0, 300) : "", chars: result.output.length, searches: result.searches || 0, images: result.images?.length || 0 });
  log(failed ? `✗ ${where}: ${result.error.slice(0, 300)}${limited ? " (โควตาแพ็กเกจหมด: ระบบจะใช้ API แทนจนกว่าจะรีเซ็ต)" : ""}`
    : `✓ ${where}: ${result.output.length.toLocaleString()} ตัวอักษร ใน ${seconds} วิ (${result.model}${result.searches ? ` • ค้นเว็บ ${result.searches} ครั้ง` : ""}${result.sources.length ? ` • ลิงก์ ${result.sources.length}` : ""}${result.images?.length ? ` • รูป ${result.images.length}` : ""})`);
}

/**
 * The worker: asks every connected app for work every few seconds, runs what it is given on the engine the job
 * names, at most `concurrency` jobs at a time over all apps. `stop` (an AbortSignal) ends it, for tests.
 */
export async function startWorker({ stop, lock = true } = {}) {
  if (lock) await takeLock();
  ensureConfig();
  let chosen = JSON.stringify(enginesOf(readConfig()));
  let engines = detect(enginesOf(readConfig()));
  hub.engines = engines;
  let detectedAt = Date.now();
  hub.redetect = () => { chosen = JSON.stringify(enginesOf(readConfig())); engines = detect(enginesOf(readConfig())); hub.engines = engines; detectedAt = Date.now(); changed(); return engines; };
  const describe = () => Object.values(engines).filter((e) => e.bin).map((e) => `${e.label}: ${!e.on ? "ปิดไว้" : e.ready ? `${e.status.version}${e.status.plan ? ` (${e.status.plan})` : ""}` : "ยังไม่ได้ล็อกอิน"}`).join(" • ") || "ยังไม่ได้ติดตั้ง AI ตัวไหน";
  log(`Homeday AI Worker ${VERSION} • ${describe()}`);
  for (const e of Object.values(engines)) if (e.status?.warning) log(`คำเตือน: ${e.status.warning}`);
  const running = hub.running;
  const states = new Map();
  hub.pollNow = (url) => { const state = states.get(url); if (!state) return false; state.nextAt = 0; return true; };
  hub.nextPoll = (url) => states.get(url)?.nextAt || 0;
  hub.retryLimit = (url) => {
    const state = states.get(url);
    if (!state || hub.apps.get(url)?.status !== "limited") return false;
    Object.assign(state, { retry: true, nextAt: 0 });
    return true;
  };
  const busyWith = (url) => [...running.keys()].some((key) => key.startsWith(`${url}#`));
  let shown = null;
  const quit = () => { log("ปิด worker"); for (const run of running.values()) run?.kill?.("ปิด worker"); hub.emit("quit"); setTimeout(() => process.exit(0), 300); };
  hub.quit = quit;
  if (lock) { process.on("SIGINT", quit); process.on("SIGTERM", quit); }
  updater.onChange = changed;

  while (!stop?.aborted) {
    // updates itself from GitHub releases (src/update.mjs); not in tests (stop)
    if (!stop) updateTick({ idle: running.size === 0 && !lookupBusy() && !catalogBusy(), restart: quit });
    // the log keeps 24 hours, the jobs 7 days (src/history.mjs)
    const gone = housekeep();
    if (gone) { log(`ล้างประวัติงานที่เก่ากว่า 7 วันแล้ว ${gone} งาน`); changed(); }
    // a CLI signed in or out meanwhile, or the AIs switched on changed
    if (Date.now() - detectedAt > 10 * 60_000 || JSON.stringify(enginesOf(readConfig())) !== chosen) {
      detectedAt = Date.now();
      const before = describe();
      hub.redetect();
      if (describe() !== before) log(`เปลี่ยนแปลง: ${describe()}`);
    }
    const anyAi = Object.values(engines).some((e) => e.ready);
    if (!anyAi && !takesLookups(readConfig()) && !workingConnections(readConfig()).some((c) => catalogSlot(c))) {
      if (shown !== "none") { shown = "none"; log("ยังไม่มี AI ตัวไหนพร้อม: เปิดหน้าสถานะ (homeday-ai-worker open) แล้วเลือก ติดตั้ง และล็อกอิน AI ที่จะใช้"); }
      // checked again soon: the status page's buttons sign in, and redetect() wakes this up
      for (let i = 0; i < (stop ? 2 : 15) && !Object.values(engines).some((e) => e.ready) && JSON.stringify(enginesOf(readConfig())) === chosen; i++) await sleep(stop ? 100 : 1000);
      if (!Object.values(engines).some((e) => e.ready)) detectedAt = Date.now() - 9.5 * 60_000;
      continue;
    }
    // read every round: `add` and `remove` take effect without a restart
    const config = readConfig();
    const concurrency = concurrencyOf(config);
    const list = workingConnections(config);
    const names = config.paused ? "paused" : list.map((c) => c.name || host(c.url)).join(", ");
    if (names !== shown) {
      shown = names;
      log(config.paused ? "หยุดรับงานชั่วคราว (งานไปที่ API จนกว่าจะเปิดรับอีกครั้ง)" : list.length ? `รับงานจาก: ${names}` : "ยังไม่ได้เชื่อมกับระบบไหน: เปิดหน้าสถานะ (homeday-ai-worker open) แล้วกดเชื่อมต่อ");
      changed();
    }
    for (const url of hub.apps.keys()) if (!list.some((c) => c.url === url)) hub.apps.delete(url);
    const info = infoOf(engines, concurrency);
    for (const connection of list) {
      const state = states.get(connection.url) || { nextAt: 0, failures: 0, last: "", token: "" };
      if (state.token !== connection.token) Object.assign(state, { nextAt: 0, failures: 0, last: "", token: connection.token, retry: false, refused: false });
      states.set(connection.url, state);
      // a new interval counts from the last time this app was asked
      const every = pollMsOf(connection);
      if (state.every !== every) { if (state.every && state.askedAt) state.nextAt = Math.min(state.nextAt, state.askedAt + every); state.every = every; }
      if (Date.now() < state.nextAt) continue;
      state.askedAt = Date.now();
      const label = connection.name || host(connection.url);
      // kept until an answer came back, so a failed call does not lose it
      const retry = Boolean(state.retry);
      try {
        const mine = [...running.keys()].filter((key) => key.startsWith(`${connection.url}#`)).map((key) => Number(key.slice(connection.url.length + 1)));
        const free = draining() || !anyAi ? 0 : Math.max(0, concurrency - running.size);
        const lookup = lookupOffer(config, draining());
        const slot = catalogSlot(connection, draining());
        const reply = await call(connection, "poll", { free, running: mine, info: { ...info, poll: Math.round(every / 1000) }, ...(retry ? { retry: true } : {}), ...(lookup ? { lookup } : {}), ...(slot ? { catalog: slot.offer } : {}) });
        // a deed lookup (landsmaps.mjs) runs beside the AI jobs; ask again right after, more may be waiting
        if (lookup?.free && reply.lookup) void runLookup(connection, reply.lookup).then((did) => { if (did) state.nextAt = Math.min(state.nextAt, Date.now() + 500); });
        if (slot && reply.catalog?.version === 1) {
          void runCatalog(connection, slot, reply.catalog.job);
          if (reply.catalog.script && slot.offer.scriptFree) {
            void runPublicCatalog(connection, slot, reply.catalog.script).finally(() => {
              state.nextAt = Math.min(state.nextAt, Date.now() + 1000);
            });
          }
        }
        state.failures = 0;
        const now = reply.limitedUntil && new Date(reply.limitedUntil) > new Date() ? "limited" : reply.status || "active";
        if (retry) {
          state.retry = false;
          state.refused = now === "limited";
          log(`${label}: ${state.refused ? "ขอเลิกพักเพราะโควตาแล้ว แต่ระบบนี้ยังพักอยู่ (ระบบต้องอัปเดต SDK ก่อน)" : "เลิกพักเพราะโควตา รับงานต่อ"}`);
          changed();
        }
        if (now !== "limited") state.refused = false;
        hub.apps.set(connection.url, { status: now, message: state.refused ? "ระบบนี้ยังไม่รองรับปุ่มลองใหม่ จะรับงานต่อเมื่อถึงเวลา" : "", lastOkAt: Date.now(), limitedUntil: now === "limited" ? reply.limitedUntil : null });
        if (now !== state.last) {
          changed();
          state.last = now;
          log(`${label}: ${now === "active" ? "✓ พร้อมรับงาน" : now === "limited" ? `โควตาแพ็กเกจหมด ถึง ${new Date(reply.limitedUntil).toLocaleString("th-TH")} (งานไปที่ API)` : `สถานะ ${now}`}`);
        }
        for (const id of reply.stop || []) running.get(`${connection.url}#${id}`)?.kill?.("ระบบยกเลิกงานนี้แล้ว");
        for (const job of reply.jobs || []) {
          const key = `${connection.url}#${job.id}`;
          if (running.has(key)) continue;
          log(`→ ${label} #${job.id} ${job.label || ""} (${job.engine || "อัตโนมัติ"} ${job.model || ""}${job.tools?.length ? ` • ${job.tools.join(",")}` : ""}${job.input ? " • ไฟล์แนบ" : ""})`);
          running.set(key, null);
          // when this app's last job is done, ask it again right away (more may be waiting), then at its interval
          runJob(connection, job, engines, running, key).finally(() => { running.delete(key); if (!busyWith(connection.url)) state.nextAt = Math.min(state.nextAt, Date.now() + 1000); changed(); });
        }
      } catch (error) {
        state.failures += 1;
        const before = hub.apps.get(connection.url);
        hub.apps.set(connection.url, { status: error.revoked ? "revoked" : "error", message: error.message, lastOkAt: before?.lastOkAt || 0, limitedUntil: null });
        if (before?.status !== (error.revoked ? "revoked" : "error")) changed();
        if (error.revoked && state.failures === 1) hub.emit("revoked", connection.url);
        if (error.revoked) { state.last = "revoked"; if (state.failures === 1 || state.failures % 100 === 0) log(`${label}: คีย์ถูกยกเลิกแล้ว กดเชื่อมต่อใหม่ในหน้าสถานะ หรือลบออก`); }
        else if (state.failures === 1 || state.failures % 20 === 0) log(`ติดต่อ ${label} ไม่ได้ (${error.message}) จะลองใหม่เรื่อยๆ`);
      }
      state.nextAt = Date.now() + (state.failures ? Math.min(state.last === "revoked" ? 600_000 : 60_000, 3000 * 2 ** Math.min(state.failures, 5)) : busyWith(connection.url) ? Math.min(every, BUSY_POLL_MS) : every);
      // "try again now" was pressed while this call was out
      if (state.retry && !retry && !state.failures) state.nextAt = 0;
    }
    await sleep(stop ? 100 : 1000);
  }
  for (const run of running.values()) run?.kill?.("ปิด worker");
}
