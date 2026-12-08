import { test } from "node:test";
import assert from "node:assert/strict";
import { makeKey, parseKey } from "../src/key.mjs";
import { resetTime } from "../src/limits.mjs";
import { urlsIn, verifyUrls } from "../src/sources.mjs";
import { cleanModel, isDefaultModel, pickModel } from "../src/config.mjs";

test("a connection key carries the endpoint, token and name, and is checked", () => {
  const key = makeKey({ url: "https://app.example.com/api/ai-worker", token: "hdw_" + "x".repeat(40), name: "Example App" });
  assert.match(key, /^hdw1\./);
  assert.deepEqual(parseKey(` ${key} `), { url: "https://app.example.com/api/ai-worker", token: "hdw_" + "x".repeat(40), name: "Example App" });
  assert.throws(() => parseKey("nope"));
  assert.throws(() => parseKey(makeKey({ url: "http://evil.example/api", token: "hdw_" + "x".repeat(40) })), /https/);
  assert.doesNotThrow(() => parseKey(makeKey({ url: "http://localhost:3000/api/ai-worker", token: "hdw_" + "x".repeat(40) })));
  assert.throws(() => parseKey(makeKey({ url: "https://a.example", token: "short" })), /token/);
});

test("reads when a plan limit resets", () => {
  const now = new Date("2026-12-06T10:00:00");
  assert.equal(resetTime("limit|1765000000", now), new Date(1765000000 * 1000).toISOString());
  assert.equal(new Date(resetTime("You've hit your usage limit · resets 3pm", now)).getHours(), 15);
  assert.equal(resetTime("try again in 2 hours 5 minutes", now), new Date(now.getTime() + 125 * 60_000).toISOString());
  assert.equal(resetTime("something else", now), "");
});

test("finds cited addresses and keeps only the ones that open", async () => {
  assert.deepEqual(urlsIn("see https://a.example/x. and (https://b.example/y), https://a.example/x"), ["https://a.example/x", "https://b.example/y"]);
  const fetcher = async (url) => ({ status: url.includes("ok") ? 200 : 404 });
  assert.deepEqual(await verifyUrls(["https://ok.example/1", "https://gone.example/2"], fetcher), ["https://ok.example/1"]);
});

test("picks a job's model: the app's, else the computer's default for text or picture jobs, else the AI's own", () => {
  const config = { models: { claude: { text: "opus", image: "haiku" }, ollama: { image: "gemma3" }, codex: { text: "gpt-6-sol" } } };
  assert.equal(pickModel(config, "claude", { model: "sonnet" }, false), "sonnet");
  assert.equal(pickModel(config, "claude", { model: "default" }, false), "opus");
  assert.equal(pickModel(config, "claude", {}, true), "haiku");
  assert.equal(pickModel(config, "codex", { model: "" }, true), "gpt-6-sol"); // no picture model: the text one
  assert.equal(pickModel(config, "ollama", { model: "any" }, false), ""); // nothing set: the AI's own
  assert.equal(pickModel(config, "ollama", {}, true), "gemma3");
  assert.equal(pickModel({}, "gemini", { model: "Default" }, false), "");
  assert.ok(isDefaultModel(undefined) && isDefaultModel(" default ") && !isDefaultModel("opus"));
  assert.equal(cleanModel("qwen2.5:3b"), "qwen2.5:3b");
  assert.equal(cleanModel("default"), "");
  assert.throws(() => cleanModel("opus; rm -rf /"));
});
