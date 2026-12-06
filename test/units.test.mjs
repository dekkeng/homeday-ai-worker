import { test } from "node:test";
import assert from "node:assert/strict";
import { makeKey, parseKey } from "../src/key.mjs";
import { resetTime } from "../src/limits.mjs";
import { urlsIn, verifyUrls } from "../src/sources.mjs";

test("a connection key carries the endpoint, token and name, and is checked", () => {
  const key = makeKey({ url: "https://my.homeday.co.th/api/ai-worker", token: "hdw_" + "x".repeat(40), name: "Homeday CRM" });
  assert.match(key, /^hdw1\./);
  assert.deepEqual(parseKey(` ${key} `), { url: "https://my.homeday.co.th/api/ai-worker", token: "hdw_" + "x".repeat(40), name: "Homeday CRM" });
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
