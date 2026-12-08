import { test } from "node:test";
import assert from "node:assert/strict";
import { makeKey, parseKey } from "../src/key.mjs";
import { resetTime } from "../src/limits.mjs";
import { urlsIn, verifyUrls } from "../src/sources.mjs";
import { chooseEngine, cleanModel, intervalText, isDefaultModel, kindOf, parseInterval, pollSecondsOf } from "../src/config.mjs";
import { AiWorker, MemoryStore } from "../sdk/js/index.mjs";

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

test("how often to ask an app for work: 10 s unless set, 5 s to a day, read from 10s / 5m / 1h / 1d", () => {
  assert.equal(pollSecondsOf({}), 10);
  assert.equal(pollSecondsOf({ pollSeconds: 3600 }), 3600);
  assert.equal(pollSecondsOf({ pollSeconds: 1 }), 5);
  assert.equal(pollSecondsOf({ pollSeconds: 999999 }), 86400);
  assert.deepEqual(["10", "45s", "5m", "0.5h", "1h", "1d", "1วัน", "3", "2d", "x"].map(parseInterval), [10, 45, 300, 1800, 3600, 86400, 86400, null, null, null]);
  assert.deepEqual([10, 300, 3600, 86400, 90].map(intervalText), ["10 วิ", "5 นาที", "1 ชั่วโมง", "วันละครั้ง", "90 วิ"]);
});

test("the SDK counts a computer that asks hourly as online for that hour, and says when it asks next", async () => {
  const store = new MemoryStore();
  const ai = new AiWorker({ name: "App", linkUrl: "http://localhost/link", store });
  const seen = Date.now() - 10 * 60_000;
  await store.addConnection({ user: "u", name: "slow", tokenHash: "a", status: "active", info: { engines: "claude", poll: 3600 }, seenAt: seen });
  await store.addConnection({ user: "u", name: "quiet", tokenHash: "b", status: "active", info: { engines: "claude", poll: 10 }, seenAt: seen });
  const [slow, quiet] = await ai.computers("u");
  assert.equal(slow.online, true);
  assert.equal(slow.pollSeconds, 3600);
  assert.equal(slow.nextPollAt, seen + 3600_000);
  assert.equal(quiet.online, false);
  assert.equal((await ai.ready("u"))?.name, "slow");
});

test("info.models: each AI's models as one list, what it reports first, no commas, short enough", async () => {
  const { modelList } = await import("../src/worker.mjs");
  assert.equal(modelList({ status: { models: ["gemma3:latest"] }, choices: ["gemma3:latest", "qwen2.5:3b"] }), "gemma3:latest,qwen2.5:3b");
  assert.equal(modelList({ status: {}, choices: ["sonnet", "opus", "haiku"] }), "sonnet,opus,haiku");
  assert.equal(modelList({ status: null, choices: [] }), "");
  assert.equal(modelList({ status: {}, choices: ["a,b", "c"] }), "c");
  const long = Array.from({ length: 30 }, (_, i) => `model-${i}-${"x".repeat(80)}`);
  const list = modelList({ status: {}, choices: long });
  assert.ok(list.length <= 1900 && list.split(",").length < 30);
});
