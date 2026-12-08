// The engines added after Claude Code and Codex, each against a stand-in: Gemini CLI, GitHub Copilot CLI, Ollama.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-engines-"));
process.env.GEMINI_BIN = join(here, "fake-gemini.mjs");
process.env.COPILOT_BIN = join(here, "fake-copilot.mjs");
process.env.GEMINI_CLI_HOME = mkdtempSync(join(tmpdir(), "hdw-gemini-"));
const { ensureHome } = await import("../src/paths.mjs");
const { ENGINES, detect } = await import("../src/engines/index.mjs");
const { newer } = await import("../src/engine-admin.mjs");
ensureHome();

const ctx = (input = null) => ({ input, onText: () => {}, register: () => {} });
const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("x").toString("base64") } };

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
  const copilot = ENGINES.copilot.find();
  assert.deepEqual(ENGINES.copilot.suggestModels(copilot, { version: "1.0.122" }), ["claude-sonnet-test", "gpt-test"]);
  assert.deepEqual(ENGINES.claude.suggestModels(), ["sonnet", "opus", "haiku"]);
  assert.deepEqual(ENGINES.ollama.suggestModels("", { models: ["gemma3:latest"] }), ["gemma3:latest"]);
  const found = detect(["gemini"]);
  assert.deepEqual(found.gemini.choices, ["auto", "gemini-test-pro"]);
  assert.deepEqual(found.copilot.choices || [], [], "not read for an AI switched off");
});
