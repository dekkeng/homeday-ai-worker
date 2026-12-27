// The engines added after Claude Code and Codex, each against a stand-in: Google Antigravity, Gemini CLI, GitHub Copilot CLI, Ollama.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-engines-"));
process.env.AGY_BIN = join(here, "fake-agy.mjs");
process.env.HOMEDAY_AI_WORKER_AGY_START_MS = "3000";
process.env.GEMINI_BIN = join(here, "fake-gemini.mjs");
process.env.COPILOT_BIN = join(here, "fake-copilot.mjs");
process.env.GEMINI_CLI_HOME = mkdtempSync(join(tmpdir(), "hdw-gemini-"));
for (const key of ["GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT_ID", "FAKE_AGY"]) delete process.env[key];
const { ensureHome, WORK } = await import("../src/paths.mjs");
const { ENGINES, detect } = await import("../src/engines/index.mjs");
const { installOrUpdate, newer, runsItself } = await import("../src/engine-admin.mjs");
const { LIMIT_RE, resetTime } = await import("../src/limits.mjs");
ensureHome();

const ctx = (input = null) => ({ input, onText: () => {}, register: () => {} });
const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("x").toString("base64") } };

const pdf = { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from("x").toString("base64") } };
const agy = (job, input, more = {}) => ENGINES.antigravity.runJob(ENGINES.antigravity.find(), { id: 1, ...job }, { ...ctx(input), ...more });
/** Runs with the stand-in behaving as `how` says. */
async function behaving(how, run) {
  process.env.FAKE_AGY = how;
  try { return await run(); } finally { delete process.env.FAKE_AGY; }
}

test("Antigravity: no tools and a data folder of its own, files inside the message, permissions refused, no API key", async () => {
  process.env.GEMINI_API_KEY = "x";
  try {
    const seen = [];
    const out = await agy({ system: "sys", prompt: "hi" }, [picture, pdf], { onText: (t) => seen.push(t) });
    assert.equal(out.error, "");
    assert.equal(out.output, "สวัสดี tools=[] own=true system=true files=image/png+application/pdf permission=cancelled key=false");
    assert.equal(out.model, "gemini-test-high", "the model it says it runs on");
    assert.equal(out.searches, 0);
    assert.deepEqual(out.usage, { totalTokens: 9 });
    assert.equal(seen[0], "สวัสดี ", "shown while it is written, whole Thai letters");
  } finally {
    delete process.env.GEMINI_API_KEY;
  }
  assert.deepEqual(readdirSync(WORK).filter((name) => name.startsWith("antigravity-")), [], "the job's folder is deleted");
});

test("Antigravity: web search only for web jobs, the model a job names, one it does not have is an error", async () => {
  const web = await agy({ prompt: "hi", tools: ["web"], model: "gemini-test-low" });
  assert.match(web.output, /^ขอค้นก่อน\n\nสวัสดี tools=\[search_web\]/);
  assert.equal(web.searches, 1);
  assert.equal(web.model, "gemini-test-low");
  const unknown = await agy({ prompt: "hi", model: "nope" });
  assert.equal(unknown.error, "Unknown model ID: nope");
  assert.equal(unknown.output, "");
});

test("Antigravity: failures are errors: the plan's limit, a crash, a refusal, a cancelled job, one that never answers", async () => {
  const [limit, died, refused, cancelled] = await Promise.all([
    agy({ prompt: "LIMIT" }), agy({ prompt: "DIE" }), agy({ prompt: "REFUSE" }),
    agy({ prompt: "SLOW" }, null, { register: (kill) => setTimeout(() => kill("ยกเลิก"), 700) }),
  ]);
  assert.match(limit.error, LIMIT_RE);
  assert.notEqual(resetTime(limit.error), "");
  assert.match(died.error, /something broke/);
  assert.match(refused.error, /refusal/);
  assert.equal(cancelled.error, "ยกเลิก");
  assert.match((await behaving("hang", () => agy({ prompt: "hi" }))).error, /ค้างตอนเริ่ม/);
});

test("Antigravity: signed in with Google counts, signed out or an API key does not", async () => {
  const status = () => ENGINES.antigravity.status(ENGINES.antigravity.find());
  assert.deepEqual([status().version, status().loggedIn, status().account], ["1.6.4", true, "someone@example.com"]);
  assert.equal((await behaving("signed-out", async () => status())).loggedIn, false);
  const key = await behaving("api-key", async () => status());
  assert.equal(key.loggedIn, false);
  assert.match(key.warning, /API key/);
});

test("AIs not on npm: Antigravity installs and updates by itself, Ollama opens its download page", async () => {
  assert.equal(runsItself(ENGINES.antigravity, false), true);
  assert.equal(runsItself(ENGINES.ollama, false), false);
  const opened = [];
  assert.match(await installOrUpdate("antigravity", { bin: ENGINES.antigravity.find(), open: (url) => opened.push(url) }), /^อัปเดต Google Antigravity แล้ว/);
  await installOrUpdate("ollama", { open: (url) => opened.push(url) });
  assert.deepEqual(opened, ["https://ollama.com/download"]);
});

test("Gemini CLI: a personal Google sign-in is not ready (Google ended it), a company's with its project is", () => {
  const home = process.env.GEMINI_CLI_HOME;
  process.env.GEMINI_CLI_HOME = mkdtempSync(join(tmpdir(), "hdw-gemini-in-"));
  try {
    mkdirSync(join(process.env.GEMINI_CLI_HOME, ".gemini"));
    writeFileSync(join(process.env.GEMINI_CLI_HOME, ".gemini", "oauth_creds.json"), "{}");
    const personal = detect(["gemini"]).gemini;
    assert.equal(personal.ready, false);
    assert.match(personal.status.warning, /Antigravity/);
    process.env.GOOGLE_CLOUD_PROJECT = "company";
    assert.equal(detect(["gemini"]).gemini.ready, true);
  } finally {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    process.env.GEMINI_CLI_HOME = home;
  }
});

test("Gemini CLI: streams the answer, denies the shell, web only when asked, pictures as @files", async () => {
  const bin = ENGINES.gemini.find();
  assert.equal(bin, process.env.GEMINI_BIN);
  assert.equal(ENGINES.gemini.status(bin).loggedIn, false, "no Google sign-in cached yet");
  const plain = await ENGINES.gemini.runJob(bin, { id: 1, prompt: "hi" }, ctx([picture]));
  assert.equal(plain.error, "");
  assert.equal(plain.output, "shell-denied=true web=false files=1");
  const web = await ENGINES.gemini.runJob(bin, { id: 2, prompt: "hi", tools: ["web"], model: "gemini-2.5-pro" }, ctx());
  assert.match(web.output, /web=true/);
  assert.equal(web.model, "gemini-2.5-pro");
  assert.equal(web.searches, 1);
  assert.deepEqual(web.sources, ["https://seen.example/g"]);
});

test("GitHub Copilot CLI: shell and writes denied, URLs only for web jobs, long tasks as an attachment, errors reported", async () => {
  const bin = ENGINES.copilot.find();
  assert.equal(ENGINES.copilot.status(bin).version, "1.0.122");
  const out = await ENGINES.copilot.runJob(bin, { id: 1, prompt: "hi" }, ctx([picture]));
  assert.equal(out.output, "denied=true urls=false attachments=1 long=false");
  const long = await ENGINES.copilot.runJob(bin, { id: 2, prompt: "x".repeat(30_000), tools: ["web"] }, ctx());
  assert.equal(long.output, "denied=true urls=true attachments=1 long=true");
  const failed = await ENGINES.copilot.runJob(bin, { id: 3, prompt: "FAIL" }, ctx());
  assert.match(failed.error, /not logged in/);
});

test("Ollama: the local server's models, streamed answers, pictures for models that see, no web", async () => {
  const server = spawn(process.execPath, [join(here, "fake-ollama.mjs")], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((ok) => server.stdout.once("data", (d) => ok(String(d).trim())));
  process.env.OLLAMA_HOST = `127.0.0.1:${port}`;
  try {
    const status = ENGINES.ollama.status();
    assert.equal(status.loggedIn, true);
    assert.deepEqual(status.models, ["gemma3:latest", "qwen2.5:3b"]);
    const out = await ENGINES.ollama.runJob("", { id: 1, system: "sys", prompt: "hi", model: "gemma3" }, ctx([picture]));
    assert.equal(out.output, "สวัสดี");
    assert.equal(out.model, "gemma3:latest");
    const asked = await (await fetch(`http://127.0.0.1:${port}/last`)).json();
    assert.equal(asked.messages[0].role, "system");
    assert.equal(asked.messages[1].images.length, 1);
    assert.equal((await ENGINES.ollama.runJob("", { id: 2, prompt: "hi", model: "nope" }, ctx())).error.includes("nope"), true);
    assert.match((await ENGINES.ollama.runJob("", { id: 3, prompt: "hi", tools: ["web"] }, ctx())).error, /ค้นเว็บไม่ได้/);
  } finally {
    server.kill();
  }
});

test("only the engines switched on are ready; versions compare as numbers", () => {
  const found = detect(["copilot"]);
  assert.equal(found.gemini.on, false);
  assert.equal(found.gemini.ready, false);
  assert.equal(found.copilot.on, true);
  assert.ok(newer("1.2.10", "1.2.9"));
  assert.ok(!newer("0.72.1", "0.72.1"));
  assert.ok(newer("v0.40.21", "0.33.2"));
});

test("a Codex too old for the lock-down flags is told to update, not run without them", async () => {
  process.env.FAKE_CODEX_OLD = "1";
  try {
    const result = await ENGINES.codex.runJob(join(here, "fake-codex.mjs"), { id: 9, prompt: "hi" }, ctx());
    assert.match(result.error, /เก่าเกินไป.*อัปเดต Codex/);
    assert.match(result.detail, /^error: unexpected argument/, "the stand-in itself ran");
    assert.equal(result.output, "");
  } finally {
    delete process.env.FAKE_CODEX_OLD;
  }
});

test("each AI offers its model names for the settings, read from its own CLI", () => {
  const gemini = ENGINES.gemini.find();
  assert.deepEqual(ENGINES.gemini.suggestModels(gemini, { version: "0.72.1" }), ["auto", "gemini-test-pro"]);
  assert.deepEqual(ENGINES.antigravity.suggestModels(ENGINES.antigravity.find(), { version: "1.6.4" }), ["gemini-test-high", "gemini-test-low"]);
  const copilot = ENGINES.copilot.find();
  assert.deepEqual(ENGINES.copilot.suggestModels(copilot, { version: "1.0.122" }), ["claude-sonnet-test", "gpt-test"]);
  assert.deepEqual(ENGINES.claude.suggestModels(), ["sonnet", "opus", "haiku"]);
  assert.deepEqual(ENGINES.ollama.suggestModels("", { models: ["gemma3:latest"] }), ["gemma3:latest"]);
  const found = detect(["gemini"]);
  assert.deepEqual(found.gemini.choices, ["auto", "gemini-test-pro"]);
  assert.deepEqual(found.copilot.choices || [], [], "not read for an AI switched off");
});
