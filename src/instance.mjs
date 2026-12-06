import { createServer, get } from "node:http";
import { userInfo } from "node:os";
import { VERSION } from "./paths.mjs";

/*
 * One worker per computer. The running worker listens on a fixed port of 127.0.0.1: taking a port is atomic and
 * covers every user and data folder of the computer, and the system gives it back the moment the process ends,
 * however it ends (no stale lock, no reused pid). Another start finds the port taken, asks who has it, and steps
 * aside (opening that worker's status page when it is the same user's). It answers only who it is: no secret.
 */

export const LOCK_PORT = Number(process.env.HOMEDAY_AI_WORKER_LOCK_PORT) || 47814;
export const me = () => { try { return userInfo().username; } catch { return ""; } };
let held = null;

/** The worker running on this computer: { pid, user, version }, or null. */
export function holder(port = LOCK_PORT) {
  return new Promise((resolve) => {
    const req = get({ host: "127.0.0.1", port, path: "/", agent: false, timeout: 2000 }, (res) => {
      let raw = "";
      res.on("data", (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
      res.on("end", () => { try { const d = JSON.parse(raw); resolve(d?.app === "homeday-ai-worker" ? d : null); } catch { resolve(null); } });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

/**
 * Takes this computer's one worker place. { ok: true } (this process is the worker now), or { ok: false, holder }
 * when another worker has it. A port held by some other program cannot say who it is: the worker runs anyway,
 * with a warning, guarded only by its lock file.
 */
export function acquire(port = LOCK_PORT) {
  if (held) return Promise.resolve({ ok: true });
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ app: "homeday-ai-worker", pid: process.pid, user: me(), version: VERSION }));
    });
    server.once("error", async (error) => {
      if (error.code !== "EADDRINUSE") return resolve({ ok: true, warning: `กันเปิดซ้อนไม่ได้ (${error.message})` });
      // a worker that has just started may answer a moment later
      for (let i = 0; i < 3; i++) {
        const other = await holder(port);
        if (other) return resolve({ ok: false, holder: other });
        await new Promise((r) => setTimeout(r, 300));
      }
      resolve({ ok: true, warning: `port ${port} ถูกโปรแกรมอื่นใช้อยู่ กันเปิดซ้อนได้แค่ในโฟลเดอร์ข้อมูลเดียวกัน` });
    });
    server.listen(port, "127.0.0.1", () => { held = server; server.unref(); resolve({ ok: true }); });
  });
}

/** What to tell someone whose start found another worker running. */
export const runningElsewhere = (other) => (other.user && other.user !== me()
  ? `มี Homeday AI Worker ของผู้ใช้ ${other.user} ทำงานอยู่บนเครื่องนี้แล้ว (เปิดได้เครื่องละตัว)`
  : `worker ทำงานอยู่แล้ว (pid ${other.pid}) เปิดได้เครื่องละตัว`);
