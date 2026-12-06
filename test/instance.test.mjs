import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const { acquire, holder } = await import("../src/instance.mjs");
const instance = fileURLToPath(new URL("../src/instance.mjs", import.meta.url));

/** Another process trying to take the place: prints what acquire() said, then holds it a moment. */
function other(port, holdMs = 0) {
  const code = `const { acquire } = await import(${JSON.stringify(new URL(`file:///${instance.replace(/\\/g, "/")}`).href)});
const got = await acquire(${port}); console.log(JSON.stringify(got)); setTimeout(() => {}, ${holdMs});`;
  return new Promise((done) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", () => done(JSON.parse(out.trim() || "{}")));
  });
}

const freePort = () => new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });

test("one worker per computer: a second process finds the first and steps aside", async () => {
  const port = await freePort();
  assert.deepEqual(await acquire(port), { ok: true });
  const who = await holder(port);
  assert.equal(who.pid, process.pid);
  const second = await other(port);
  assert.equal(second.ok, false);
  assert.equal(second.holder.pid, process.pid);
});

test("two starting at the same moment: exactly one gets it", async () => {
  const port = await freePort();
  const results = await Promise.all([other(port, 1500), other(port, 1500), other(port, 1500)]);
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
  assert.ok(results.filter((r) => !r.ok).every((r) => r.holder?.app === "homeday-ai-worker"));
});

test("a port another program holds does not stop the worker (it warns)", async () => {
  const port = await freePort();
  const squatter = createServer((socket) => socket.end("not http")).listen(port, "127.0.0.1");
  await new Promise((r) => squatter.once("listening", r));
  const got = await other(port);
  assert.equal(got.ok, true);
  assert.match(got.warning, /โปรแกรมอื่น/);
  squatter.close();
  assert.equal(await holder(await freePort()), null);
});
