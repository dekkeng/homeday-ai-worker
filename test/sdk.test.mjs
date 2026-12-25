// The server SDKs (sdk/) against the real worker: connect through the allow page, run jobs, pictures in and out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "..");
process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-sdk-"));
process.env.HOMEDAY_AI_WORKER_OFFLINE = "1";
process.env.CLAUDE_BIN = join(here, "fake-claude.mjs");
process.env.CODEX_BIN = join(here, "fake-codex.mjs");
process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), "hdw-codex-"));
const { setSettings, readConfig } = await import("../src/config.mjs");
const { setQuiet } = await import("../src/log.mjs");
const { linkViaBrowser } = await import("../src/link.mjs");
const { addConnection } = await import("../src/config.mjs");
const { parseKey } = await import("../src/key.mjs");
const { hub, startWorker } = await import("../src/worker.mjs");
const { AiWorker, AiWorkerError, SqliteStore, MemoryStore } = await import("../sdk/js/index.mjs");
setQuiet(true);
setSettings({ engines: ["claude", "codex"] });

/** Plays the person in the browser: opens the allow page, presses the button, follows the redirect to the worker. */
const browser = (decision = "allow") => async (url) => {
  const page = await (await fetch(url)).text();
  const form = new URLSearchParams({ decision });
  for (const [, name, value] of page.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)) form.set(name, value.replace(/&amp;/g, "&").replace(/&quot;/g, '"'));
  const res = await fetch(url.split("?")[0], { method: "POST", body: form, headers: { "Content-Type": "application/x-www-form-urlencoded" }, redirect: "manual" });
  assert.equal(res.status, 302, `allow page answered ${res.status}`);
  await fetch(res.headers.get("location"));
};

/** The plan's limit pauses the app; "try again now" on the worker ends the pause at once. `ask(prompt)` → the error's code, or "". */
async function limitComesBack(ask, url) {
  const until = async (status) => { for (let i = 0; hub.apps.get(url)?.status !== status; i++) { assert.ok(i < 150, `never ${status}`); await new Promise((r) => setTimeout(r, 100)); } };
  await until("active");
  assert.equal(hub.retryLimit(url), false, "not paused: nothing to do");
  assert.equal(await ask("LIMIT"), "limited");
  await until("limited");
  assert.equal(await ask("while paused"), "no_worker");
  assert.equal(hub.retryLimit(url), true);
  await until("active");
  assert.equal(await ask("after the limit came back"), "");
}

const stop = new AbortController();
const working = startWorker({ stop: stop.signal, lock: false });

test("JavaScript SDK: link through the allow page, run jobs on any engine, pictures in and out, no worker = no_worker", async () => {
  let ai;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    if (pathname === "/api/ai-worker") return ai.node()(req, res);
    if (pathname === "/ai-worker/link") return ai.nodeLinkPage(req, res, { user: "u1", userLabel: "u1@example.com" });
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://localhost:${server.address().port}`;
  ai = new AiWorker({ name: "JS App", linkUrl: `${base}/ai-worker/link`, secret: "s3cret", store: new SqliteStore(join(process.env.HOMEDAY_AI_WORKER_HOME, "js.db")) });
  try {
    // a forged form (no signature) is refused; saying no tells the worker
    const bad = await ai.linkPage({ method: "POST", form: { name: "x", challenge: "a".repeat(43), state: "s", callback: "http://127.0.0.1:1/callback", decision: "allow", sig: "nope" }, user: "u1" });
    assert.equal(bad.status, 400);
    assert.equal((await ai.linkPage({ query: { callback: "https://evil.example/callback", challenge: "a".repeat(43), state: "s" }, user: "u1" })).status, 400);
    await assert.rejects(linkViaBrowser(base, { open: browser("deny"), name: "PC-1" }), /อนุญาต|denied/);
    const entry = await linkViaBrowser(base, { open: browser("allow"), name: "PC-1" });
    assert.equal(entry.name, "JS App");
    assert.equal(entry.account, "u1@example.com");

    const plain = await ai.run({ user: "u1", prompt: "hello", system: "be brief" }, { wait: 15_000, every: 100 });
    assert.equal(plain.engine, "claude", "no engine named: the first one the computer has");
    assert.match(plain.output, /blocks=text/);

    const seen = await ai.run({ user: "u1", prompt: "look", engine: "claude", images: [{ data: Buffer.from("fake"), mediaType: "image/png" }] }, { wait: 15_000, every: 100 });
    assert.match(seen.output, /blocks=text,image/, "the picture reached the AI");

    const drawn = await ai.run({ user: "u1", prompt: "DRAW a cat", tools: ["image"] }, { wait: 15_000, every: 100 });
    assert.equal(drawn.engine, "codex", "only codex can create pictures");
    assert.equal(drawn.images.length, 1);
    assert.equal(drawn.images[0].source.media_type, "image/png");

    // another user's work never goes to this computer
    await assert.rejects(ai.run({ user: "someone-else", prompt: "x" }, { wait: 1500, every: 100 }), (e) => e instanceof AiWorkerError && e.code === "no_worker");
    // nor work for an engine it does not have
    await assert.rejects(ai.run({ user: "u1", prompt: "x", engine: "ollama" }, { wait: 1500, every: 100 }), (e) => e.code === "no_worker");

    const [computer] = await ai.computers("u1");
    assert.equal(computer.name.length > 0, true);
    assert.equal(computer.online, true);
    assert.deepEqual(computer.engines, ["claude", "codex"]);
    await limitComesBack((prompt) => ai.run({ user: "u1", prompt, engine: "claude" }, { wait: prompt === "while paused" ? 1500 : 15_000, every: 100 }).then(() => "", (e) => e.code), `${base}/api/ai-worker`);
  } finally {
    server.close();
  }
});

test("JavaScript SDK: a key connects a computer without a browser, and revoking it stops it", async () => {
  let ai;
  const server = createServer((req, res) => ai.node()(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const endpoint = `http://localhost:${server.address().port}/api/ai-worker`;
  ai = new AiWorker({ name: "Key App", linkUrl: "", store: new MemoryStore() });
  try {
    const key = await ai.createKey("u2", { endpoint, userLabel: "u2@example.com" });
    addConnection(parseKey(key));
    const out = await ai.run({ user: "u2", prompt: "hi", engine: "codex" }, { wait: 15_000, every: 100 });
    assert.match(out.output, /model=default/);
    const [c] = await ai.computers("u2");
    await ai.revoke("u2", c.id);
    await assert.rejects(ai.run({ user: "u2", prompt: "x" }, { wait: 1500, every: 100 }), (e) => e.code === "no_worker");
  } finally {
    server.close();
  }
});

const python = ["python", "python3", "py"].find((p) => spawnSync(p, ["--version"]).status === 0);
test("Python SDK: the example app links and runs a job on the worker", { skip: !python && "no python" }, async () => {
  const port = 30000 + Math.floor(Math.random() * 20000);
  const child = spawn(python, ["-I", join(root, "sdk", "python", "examples", "server.py")], { env: { ...process.env, PORT: String(port), PUBLIC_URL: `http://localhost:${port}` }, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  try {
    await new Promise((ok, fail) => { child.stdout.once("data", ok); child.once("exit", () => fail(new Error(`python exited: ${err}`))); });
    const base = `http://localhost:${port}`;
    const entry = await linkViaBrowser(base, { open: browser("allow"), name: "PC-PY" });
    assert.equal(entry.name, "Example App (Python)");
    const res = await (await fetch(`${base}/ask`, { method: "POST", body: JSON.stringify({ prompt: "hello from python", engine: "claude" }) })).json();
    assert.equal(res.error, undefined, res.error);
    assert.match(res.output, /blocks=text/);
    const none = await (await fetch(`${base}/ask`, { method: "POST", body: JSON.stringify({ prompt: "x", engine: "ollama" }) })).json();
    assert.equal(none.code, "no_worker");
    await limitComesBack(async (prompt) => (await (await fetch(`${base}/ask`, { method: "POST", body: JSON.stringify({ prompt, engine: "claude" }) })).json()).code || "", entry.url);
  } finally {
    child.kill();
  }
});

test("stops the worker", async () => {
  stop.abort();
  await working;
  assert.ok(readConfig().connections.length >= 2);
});
