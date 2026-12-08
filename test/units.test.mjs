import { test } from "node:test";
import assert from "node:assert/strict";
import { makeKey, parseKey } from "../src/key.mjs";
import { resetTime } from "../src/limits.mjs";
import { urlsIn, verifyUrls } from "../src/sources.mjs";
import { chooseEngine, cleanModel, isDefaultModel, kindOf } from "../src/config.mjs";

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

test("picks a job's AI: the one the app names with its model, else the default set for the job's kind, else the first that can", () => {
  const engines = {
    claude: { ready: true, can: ["web", "input"] },
    codex: { ready: true, can: ["web", "input", "image"] },
    gemini: { ready: false, can: ["web", "input"] },
    ollama: { ready: true, can: ["input"] },
  };
  const config = { defaults: { text: { engine: "ollama", model: "qwen2.5:3b" }, image: { engine: "codex", model: "gpt-6-sol" }, video: { engine: "gemini", model: "" } } };
  const pick = (job, c = config) => { const p = chooseEngine(c, job, engines); return `${p.engine}|${p.model}|${p.from}`; };
  assert.equal(pick({ engine: "claude", model: "opus" }), "claude|opus|job");
  assert.equal(pick({ engine: "claude", model: "default" }), "claude||job"); // named AI, no model: its own default
  assert.equal(pick({ prompt: "x" }), "ollama|qwen2.5:3b|default");
  assert.equal(pick({ tools: ["image"] }), "codex|gpt-6-sol|default");
  assert.equal(pick({ input: true }), "ollama|qwen2.5:3b|default"); // reading a picture is a text job
  assert.equal(pick({ tools: ["web"] }), "claude||first"); // the text default (ollama) cannot search the web
  assert.equal(chooseEngine(config, { tools: ["web"] }, engines).skipped, "ollama");
  assert.equal(pick({ tools: ["video"] }), "gemini||none"); // nothing can make videos: the set one, which will say so
  assert.equal(pick({}, {}), "claude||first");
  assert.equal(pick({ tools: ["image"] }, {}), "codex||first");
  assert.equal(kindOf({ tools: ["web", "image"] }), "image");
  assert.ok(isDefaultModel(undefined) && isDefaultModel(" default ") && !isDefaultModel("opus"));
  assert.equal(cleanModel("qwen2.5:3b"), "qwen2.5:3b");
  assert.equal(cleanModel("default"), "");
  assert.throws(() => cleanModel("opus; rm -rf /"));
});
