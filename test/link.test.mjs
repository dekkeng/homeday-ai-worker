import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-link-"));
process.env.HOMEDAY_AI_WORKER_UI_PORT = "47950";
const { DEFAULT_APPS, readConfig, ensureConfig } = await import("../src/config.mjs");
const { endpointOf, linkViaBrowser } = await import("../src/link.mjs");
const { setQuiet } = await import("../src/log.mjs");
const { startUi, stopUi } = await import("../src/ui.mjs");
setQuiet(true);

/** A fake app: tells where its link page is and trades a code made for a challenge. */
function fakeApp() {
  const codes = new Map();
  const server = createServer((req, res) => {
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.method === "GET") return send(200, { protocol: 1, name: "Fake App", link: `http://${req.headers.host}/allow` });
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body);
      const challenge = codes.get(msg.code);
      codes.delete(msg.code);
      if (msg.action !== "link" || !challenge || challenge !== createHash("sha256").update(msg.verifier).digest("base64url")) return send(400, { error: "bad code" });
      send(200, { token: "hdw_linked_token_0123456789abcdef", name: "Fake App", account: "staff@example" });
    });
  });
  return { server, codes };
}

test("a new computer lists the default apps, not connected", () => {
  const config = ensureConfig();
  assert.deepEqual(config.connections.map((c) => c.url), DEFAULT_APPS.map((a) => a.url));
  assert.ok(config.connections.every((c) => !c.token && c.enabled));
  assert.equal(endpointOf("my.homeday.co.th"), "https://my.homeday.co.th/api/ai-worker");
  assert.equal(endpointOf("http://localhost:3000/"), "http://localhost:3000/api/ai-worker");
  assert.throws(() => endpointOf("http://evil.example"), /https/);
});

test("connects through the browser: the app's page sends back a code the worker trades with its verifier", async () => {
  const { server, codes } = fakeApp();
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const app = `http://localhost:${server.address().port}`;
  // plays the browser: the signed-in person presses "allow", the page sends them back with a code
  const browser = async (url) => {
    const u = new URL(url);
    assert.equal(u.origin + u.pathname, `${app}/allow`);
    const code = `code-${Math.random()}`;
    codes.set(code, u.searchParams.get("challenge"));
    const back = new URL(u.searchParams.get("callback"));
    assert.equal(back.hostname, "127.0.0.1");
    const wrong = await fetch(`${back}?code=${code}&state=not-it`);
    assert.equal(wrong.status, 400);
    const r = await fetch(`${back}?code=${code}&state=${u.searchParams.get("state")}`);
    assert.match(await r.text(), /เชื่อมกับ Fake App แล้ว/);
  };
  const entry = await linkViaBrowser(app, { open: (url) => { browser(url).catch((e) => console.error(e)); } });
  assert.equal(entry.account, "staff@example");
  const saved = readConfig().connections.find((c) => c.url === `${app}/api/ai-worker`);
  assert.equal(saved.token, "hdw_linked_token_0123456789abcdef");
  server.close();
});

test("at start, opens the allow page of every app not connected, retries one not reachable, and switches off one denied", async () => {
  const { server, codes } = fakeApp();
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const approve = `http://localhost:${port}/api/ai-worker`;
  const deny = `http://127.0.0.1:${port}/api/ai-worker`;
  const off = "https://off.example/api/ai-worker";
  const later = "http://localhost:1/api/ai-worker";
  const { saveConfig } = await import("../src/config.mjs");
  const { hub } = await import("../src/worker.mjs");
  saveConfig({ concurrency: 1, paused: false, connections: [
    { url: approve, token: "", name: "Approve", enabled: true },
    { url: deny, token: "", name: "Deny", enabled: true },
    { url: off, token: "", name: "Off", enabled: false },
    { url: later, token: "", name: "Later", enabled: true },
  ] });
  const opened = [];
  // plays the browser: allows on one host, says no on the other
  const open = (url) => {
    const u = new URL(url);
    opened.push(u.host);
    const back = new URL(u.searchParams.get("callback"));
    const state = u.searchParams.get("state");
    if (u.hostname === "127.0.0.1") { fetch(`${back}?error=denied&state=${state}`); return; }
    const code = `code-${Math.random()}`;
    codes.set(code, u.searchParams.get("challenge"));
    fetch(`${back}?code=${code}&state=${state}`);
  };
  const { startAutoConnect } = await import("../src/ui.mjs");
  try {
  startAutoConnect({ delay: 0, retryMs: 50, open });
  const find = (url) => readConfig().connections.find((c) => c.url === url);
  for (let i = 0; i < 100 && !(find(approve).token && !find(deny).enabled); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(find(approve).token, "hdw_linked_token_0123456789abcdef");
  assert.equal(find(deny).enabled, false, "saying no switches the app off");
  assert.ok(!opened.includes("off.example"), "an app switched off is not opened");
  // a key revoked later: connected again once
  saveConfig({ ...readConfig(), connections: readConfig().connections.map((c) => (c.url === approve ? { ...c, token: "hdw_revoked_000000000000000000" } : c)) });
  hub.emit("revoked", approve);
  for (let i = 0; i < 100 && find(approve).token !== "hdw_linked_token_0123456789abcdef"; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(find(approve).token, "hdw_linked_token_0123456789abcdef");
  assert.equal(opened.filter((h) => h === `localhost:${port}`).length, 2);
  assert.ok(!find(later).token, "an app not reachable stays as it is (tried again later)");
  } finally {
    server.close();
  }
});

test("the status page answers only its own session from this computer", async () => {
  const address = await startUi();
  const { port } = new URL(address);
  const t = new URL(address).searchParams.get("t");
  const get = (path, headers = {}) => new Promise((ok) => request({ host: "127.0.0.1", port, path, headers }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: b })); }).end());
  assert.equal((await get("/api/state")).status, 401);
  assert.equal((await get(`/?t=${t}`, { Host: "evil.example" })).status, 403);
  const login = await get(`/?t=${t}`);
  assert.equal(login.status, 302);
  const cookie = login.headers["set-cookie"][0].split(";")[0];
  const state = JSON.parse((await get("/api/state", { Cookie: cookie })).body);
  assert.ok(Array.isArray(state.apps));
  const post = (headers) => fetch(`http://127.0.0.1:${port}/api/action`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", ...headers }, body: JSON.stringify({ do: "pause" }) });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ "X-Hdw-UI": "1", Origin: "https://evil.example" })).status, 403);
  const ok = await (await post({ "X-Hdw-UI": "1" })).json();
  assert.equal(ok.ok, true);
  assert.equal(readConfig().paused, true);
  stopUi();
});
