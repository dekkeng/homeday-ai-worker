import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-test-"));
process.env.CLAUDE_BIN = join(here, "fake-claude.mjs");
process.env.CODEX_BIN = join(here, "fake-codex.mjs");
const { addConnection } = await import("../src/config.mjs");
const { setQuiet } = await import("../src/log.mjs");
const { startWorker } = await import("../src/worker.mjs");
setQuiet(true);

const TOKEN = "hdw_test_token_0123456789abcdef";

/** A fake app: hands out the given jobs once, serves their input, records what comes back. */
function fakeApp(jobs, inputs = {}) {
  const calls = [];
  const finished = new Map();
  let handed = false;
  let waiters = [];
  const server = createServer((req, res) => {
    if (req.url.startsWith("/listing/")) { res.writeHead(req.url === "/listing/real" ? 200 : 404); res.end(); return; }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "bad token" });
      const msg = JSON.parse(body);
      calls.push(msg);
      if (msg.action === "poll") {
        const give = !handed && msg.free > 0 ? jobs : [];
        if (give.length) handed = true;
        return send(200, { status: "active", jobs: give, stop: [] });
      }
      if (msg.action === "input") return send(200, { content: inputs[msg.id] || [] });
      if (msg.action === "progress") return send(200, { keep: true });
      if (msg.action === "finish") {
        finished.set(msg.id, msg);
        if (finished.size === jobs.length) { waiters.forEach((w) => w()); waiters = []; }
        return send(200, { ok: true });
      }
      send(400, { error: "?" });
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    ok({ base, url: `${base}/api/ai-worker`, calls, finished, done: () => new Promise((w) => (finished.size === jobs.length ? w() : waiters.push(w))), close: () => server.close() });
  }));
}

test("runs Claude and Codex jobs from an app and reports text, sources and searches", async () => {
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("png").toString("base64") } };
  const pdf = { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" } };
  const app = await fakeApp(
    [
      { id: 1, engine: "claude", model: "haiku", system: "s", prompt: "ประเมิน", label: "valuation", tools: ["web"], input: true },
      { id: 2, engine: "codex", model: "gpt-6.2-sol", system: "s", prompt: "ค้น", label: "comps", tools: ["web"], input: true },
      { id: 3, engine: "claude", model: "sonnet", system: "s", prompt: "LIMIT", label: "limit" },
    ],
    { 1: [{ type: "text", text: "รูป" }, image, pdf], 2: [{ type: "text", text: "รูป" }, image, pdf] },
  );
  process.env.FAKE_CITE = `${app.base}/listing/real ${app.base}/listing/made-up`;
  addConnection({ url: app.url, token: TOKEN, name: "Test app" });
  const stop = new AbortController();
  const worker = startWorker({ stop: stop.signal, lock: false });
  await app.done();
  stop.abort();
  await worker;
  app.close();

  const poll = app.calls.find((c) => c.action === "poll");
  assert.equal(poll.info.protocol, 1);
  assert.equal(poll.info.engines, "claude,codex");

  const claude = app.finished.get(1);
  assert.equal(claude.output, "tools=WebSearch,WebFetch blocks=text,text,image,document");
  assert.equal(claude.model, "claude-haiku-test");
  assert.deepEqual(claude.sources, ["https://seen.example/1"]);
  assert.equal(claude.searches, 1);
  assert.equal(claude.engine, "claude");

  const codex = app.finished.get(2);
  assert.match(codex.output, /model=gpt-6.2-sol images=1 web=true instructions=true pdf-note=true/);
  assert.equal(codex.searches, 1);
  assert.deepEqual(codex.sources, [`${app.base}/listing/real`]); // the made-up one does not open
  assert.ok(!codex.error);

  const limited = app.finished.get(3);
  assert.equal(limited.limited, true);
  assert.match(limited.error, /usage limit/);
  assert.ok(limited.resetsAt);
});
