import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { addConnection } from "./config.mjs";
import { host, log } from "./log.mjs";

/*
 * Connecting an app by signing in on it in the browser (PROTOCOL.md "Linking"), like a desktop app signs in with
 * OAuth: a one-off server on 127.0.0.1 waits for the browser to come back; the app's page, opened signed in, asks
 * "allow this computer?" and sends the browser back with a one-time code; the worker trades the code and the secret
 * only it holds (PKCE verifier) for a connection token. The token never passes through the browser.
 */

const LINK_WAIT_MS = 10 * 60_000;

/** "my.homeday.co.th", "https://x.co" or a full endpoint → the endpoint URL. */
export function endpointOf(address) {
  let text = String(address || "").trim();
  if (!text) throw new Error("ใส่ที่อยู่ของระบบ เช่น my.homeday.co.th");
  if (!/^https?:\/\//i.test(text)) text = `${/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(text) ? "http" : "https"}://${text}`;
  const url = new URL(text);
  if (url.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) throw new Error("ระบบต้องใช้ https");
  return /\/api\/ai-worker\/?$/.test(url.pathname) ? `${url.origin}${url.pathname.replace(/\/$/, "")}` : `${url.origin}/api/ai-worker`;
}

/** Asks the app who it is and where its "allow this computer" page is (GET on the endpoint, no token). */
export async function discover(endpoint) {
  const response = await fetch(endpoint, { headers: { "User-Agent": "homeday-ai-worker" }, redirect: "error", signal: AbortSignal.timeout(15_000) }).catch((error) => {
    throw Object.assign(new Error(`ติดต่อ ${host(endpoint)} ไม่ได้ (${error.cause?.code || error.message})`), { offline: true });
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.protocol !== 1 || typeof data.link !== "string") throw new Error(`${host(endpoint)} ยังไม่รองรับการเชื่อมผ่านเบราว์เซอร์ ให้สร้างคีย์ในเมนูของระบบแล้ววางแทน`);
  const link = new URL(data.link, endpoint);
  if (link.origin !== new URL(endpoint).origin) throw new Error("หน้าอนุญาตของระบบอยู่คนละโดเมน ไม่ปลอดภัย");
  return { name: String(data.name || host(endpoint)).slice(0, 80), link: link.toString() };
}

/** Opens a page in the default browser. */
export function openBrowser(url) {
  // tests and headless setups: print the address instead of opening a browser
  if (process.env.HOMEDAY_AI_WORKER_NO_BROWSER === "1") { log(`เปิดหน้านี้ในเบราว์เซอร์: ${url}`); return; }
  const [cmd, args] = process.platform === "win32" ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  // a computer with no browser (a Linux server): the address is in the log to open elsewhere
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => log(`เปิดเบราว์เซอร์ไม่ได้ เปิดหน้านี้เอง: ${url}`));
  child.on("exit", (code) => { if (code) log(`เปิดเบราว์เซอร์ไม่ได้ เปิดหน้านี้เอง: ${url}`); });
  child.unref();
}

const b64 = (buf) => buf.toString("base64url");
const page = (title, text, ok) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font-family:system-ui,'Noto Sans Thai',sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#f6f5f2;color:#1c1b19">
<div style="max-width:440px;padding:32px;border-radius:16px;background:#fff;box-shadow:0 2px 16px #0001;text-align:center">
<div style="font-size:40px">${ok ? "✅" : "⚠️"}</div><h2 style="margin:8px 0">${title}</h2><p style="color:#555;line-height:1.6">${text}</p>
<p style="color:#888;font-size:13px">ปิดหน้านี้ได้เลย</p></div>`;
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * Connects one app through the browser. Resolves the saved connection, or rejects (denied, timed out, wrong code).
 * `open` is how the page is opened (the browser by default; tests pass their own).
 */
export async function linkViaBrowser(address, { open = openBrowser, name = hostname() } = {}) {
  const endpoint = endpointOf(address);
  const app = await discover(endpoint);
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash("sha256").update(verifier).digest());
  const state = b64(randomBytes(16));

  return await new Promise((resolve, reject) => {
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setTimeout(() => server.close(), 500);
      if (error) reject(error);
      else resolve(value);
    };
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== "/callback") { res.writeHead(404); res.end(); return; }
      const reply = (status, html) => { res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" }); res.end(html); };
      if (url.searchParams.get("state") !== state) return reply(400, page("ลิงก์ไม่ถูกต้อง", "หน้านี้ไม่ได้มาจากการเชื่อมต่อที่เครื่องนี้เริ่มไว้", false));
      if (url.searchParams.get("error")) {
        reply(200, page("ยกเลิกแล้ว", `ไม่ได้เชื่อม ${escape(app.name)} กับเครื่องนี้`, false));
        return finish(Object.assign(new Error("ยกเลิกที่หน้าอนุญาต"), { denied: true }));
      }
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "homeday-ai-worker" },
          body: JSON.stringify({ action: "link", code: url.searchParams.get("code") || "", verifier }),
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || typeof data.token !== "string" || !data.token.startsWith("hdw_")) throw new Error(data.error || `${host(endpoint)} ตอบกลับ ${response.status}`);
        const { entry } = addConnection({ url: endpoint, token: data.token, name: data.name || app.name });
        log(`เชื่อมกับ ${entry.name} แล้ว (${host(endpoint)}${data.account ? ` • ${data.account}` : ""})`);
        reply(200, page(`เชื่อมกับ ${escape(entry.name)} แล้ว`, `เครื่องนี้จะทำงาน AI ที่${data.account ? ` <b>${escape(data.account)}</b>` : "คุณ"}สั่งในระบบนี้ ด้วยแพ็กเกจ Claude / ChatGPT ที่ล็อกอินไว้บนเครื่องนี้`, true));
        finish(null, { ...entry, account: data.account || "" });
      } catch (error) {
        reply(400, page("เชื่อมไม่สำเร็จ", escape(error.message), false));
        finish(error);
      }
    });
    const timer = setTimeout(() => finish(new Error("หมดเวลา (10 นาที) ยังไม่ได้กดอนุญาตในเบราว์เซอร์")), LINK_WAIT_MS);
    server.on("error", (error) => finish(error));
    server.listen(0, "127.0.0.1", () => {
      const callback = `http://127.0.0.1:${server.address().port}/callback`;
      const target = new URL(app.link);
      for (const [k, v] of Object.entries({ name, challenge, state, callback })) target.searchParams.set(k, v);
      open(target.toString());
    });
  });
}
