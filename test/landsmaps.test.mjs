import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-test-"));
// any file that exists: no browser is started in these tests
process.env.CHROME_BIN = process.execPath;
const { addConnection, readConfig, setSettings } = await import("../src/config.mjs");
const { cleanLookup, lookupOffer, nextDay, overLimit, runLookup, takesLookups, zoomSteps } = await import("../src/landsmaps.mjs");
const { history } = await import("../src/history.mjs");
const { setQuiet } = await import("../src/log.mjs");
const { startWorker } = await import("../src/worker.mjs");
setQuiet(true);

const job = { id: "5f0c1a2b-0000", kind: "landsmaps", province: "ระยอง", district: "เมืองระยอง", deedNo: "42987", image: true };

/** An app that records what it is told. */
const app = () => new Promise((ok) => {
  const calls = [];
  const server = createServer((req, res) => { let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => { calls.push(JSON.parse(body)); res.end(JSON.stringify({ status: "active", jobs: [], stop: [] })); }); });
  server.listen(0, "127.0.0.1", () => ok({ calls, url: `http://127.0.0.1:${server.address().port}/api/ai-worker`, close: () => server.close() }));
});

test("takes only a Thai place and a deed number: no address, script or other kind", () => {
  assert.deepEqual(cleanLookup({ ...job, url: "https://evil.example", extra: 1 }), { id: job.id, province: "ระยอง", district: "เมืองระยอง", deedNo: "42987", image: true });
  for (const bad of [null, { ...job, kind: "web" }, { ...job, deedNo: "1;2" }, { ...job, deedNo: "" }, { ...job, province: "https://evil.example" }, { ...job, district: '");alert(1)' }, { ...job, id: "../x" }, { ...job, id: 7 }]) assert.equal(cleanLookup(bad), null);
});

test("zooms in on a small plot, and less on a big one so that it still fits", () => {
  assert.deepEqual(["0 ไร่ 0 งาน 47.9 ตารางวา", "3 ไร่ 2 งาน", "4 ไร่ 0 งาน", "1,250 ไร่ 0 งาน", "", undefined].map(zoomSteps), [2, 2, 1, 0, 2, 2]);
});

test("is off until the owner switches it on", () => {
  assert.equal(takesLookups(readConfig()), false);
  assert.equal(lookupOffer(readConfig(), false), null);
  setSettings({ landsmaps: true });
  assert.deepEqual(lookupOffer(readConfig(), false), { kinds: ["landsmaps"], free: true });
  assert.equal(lookupOffer(readConfig(), true).free, false);
  setSettings({ landsmaps: false });
});

test("sends the result back, one at a time, and says when it failed", async () => {
  const a = await app();
  const connection = { url: a.url, token: "t", name: "App" };
  let release;
  const first = runLookup(connection, job, { search: () => new Promise((done) => { release = () => done({ status: "found", fields: { "01": "xxxx87" } }); }) });
  assert.equal(await runLookup(connection, { ...job, id: "another-one" }, { search: async () => ({ status: "not_found" }) }), false);
  release();
  assert.equal(await first, true);
  await runLookup(connection, job, { search: async () => { throw new Error("เว็บล่ม"); } });
  assert.deepEqual(a.calls, [
    { action: "lookup", id: job.id, status: "found", fields: { "01": "xxxx87" } },
    { action: "lookup", id: job.id, status: "failed", message: "เว็บล่ม" },
  ]);
  assert.deepEqual(history().slice(0, 2).map((j) => j.ok), [false, true]);
  a.close();
});

test("tells the daily limit from a deed that is not there, and takes none until tomorrow in Thailand", async () => {
  // the site's answer past the limit (2026-12-17); its page shows only "ไม่พบข้อมูล"
  assert.equal(overLimit('{"status":500,"result":null,"message":"เกินจำกัด 20 /วัน  \\n หากต้องการค้นหามากกว่านี้"}'), true);
  assert.equal(overLimit('{"status":200,"result":[],"message":""}'), false);
  assert.equal(new Date(nextDay(Date.parse("2026-12-17T16:59:00Z"))).toISOString(), "2026-12-17T17:00:00.000Z");
  assert.equal(new Date(nextDay(Date.parse("2026-12-17T17:00:00Z"))).toISOString(), "2026-12-18T17:00:00.000Z");
  const a = await app();
  setSettings({ landsmaps: true });
  await runLookup({ url: a.url, token: "t", name: "App" }, job, { search: async () => ({ status: "limited", message: "ครบแล้ว" }) });
  const offer = lookupOffer(readConfig(), false);
  assert.equal(offer.free, false);
  assert.equal(Date.parse(offer.limitedUntil), nextDay());
  assert.equal(history()[0].ok, false);
  a.close();
});

test("a computer with no AI still asks for lookups once switched on, and for no AI jobs", async () => {
  const a = await app();
  setSettings({ engines: ["none"], landsmaps: true });
  addConnection({ url: a.url, token: "hdw_x", name: "App" });
  const stop = new AbortController();
  const worker = startWorker({ stop: stop.signal, lock: false });
  for (let i = 0; i < 100 && !a.calls.length; i++) await new Promise((r) => setTimeout(r, 100));
  stop.abort();
  await worker;
  a.close();
  assert.equal(a.calls[0].free, 0);
  assert.equal(a.calls[0].info.lookup, "landsmaps");
  assert.deepEqual(a.calls[0].lookup.kinds, ["landsmaps"]);
});
