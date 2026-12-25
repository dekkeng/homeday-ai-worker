// The JavaScript SDK's server side on its own (no worker): what an app with its own database and pages relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AiWorker, AiWorkerError, MemoryStore, cleanImages, pickEngine, workerEngines } from "../sdk/js/index.mjs";

const hex = (text) => createHash("sha256").update(text).digest("hex");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const INFO = { name: "PC", engines: "claude,codex,ollama", can: { claude: "web,input", codex: "web,input,image", ollama: "input" }, models: { ollama: "gemma3:latest" } };

/** An app with one connected computer (token known), hashing tokens as hex like an app that had its own tables. */
async function app(options = {}) {
  const store = new MemoryStore();
  const ai = new AiWorker({ name: "App", linkUrl: "http://localhost/link", store, hashToken: hex, ...options });
  const token = "hdw_test";
  const id = await store.addConnection({ user: "7", name: "PC", tokenHash: hex(token), status: "active", info: {}, seenAt: 0, limitedUntil: 0 });
  const call = (body) => ai.handle({ body, authorization: `Bearer ${token}` });
  return { ai, store, id, call, poll: async (info = INFO, free = 4) => (await call({ action: "poll", free, running: [], info })).body };
}

test("engines: a worker that reports none runs Claude; the first engine that can do the job takes it", () => {
  assert.deepEqual(workerEngines({ name: "old" }).map((e) => e.id), ["claude"]);
  assert.deepEqual(workerEngines({ engines: "" }), []);
  const engines = workerEngines(INFO);
  assert.equal(pickEngine(engines, {}), "claude");
  assert.equal(pickEngine(engines, { tools: ["image"] }), "codex");
  assert.equal(pickEngine(engines, { engine: "ollama", tools: ["web"] }), "");
  assert.equal(cleanImages([{ type: "image", source: { type: "base64", media_type: "text/html", data: "PGI+" } }]).length, 0);
});

test("poll: tokens hashed the app's way, models per engine, one computer only, the plan's limit pauses it", async () => {
  const { ai, store, id, call, poll } = await app();
  assert.equal((await ai.handle({ body: { action: "poll" }, authorization: "Bearer nope" })).status, 401);
  const text = await ai.submit({ user: 7, prompt: "p", models: { claude: "opus", ollama: "gemma3" } });
  const picture = await ai.submit({ user: 7, prompt: "draw", tools: ["image"] });
  const elsewhere = await ai.submit({ user: 7, prompt: "x", computer: id + 1 });
  const jobs = (await poll()).jobs;
  assert.deepEqual(jobs.map((j) => [j.id, j.engine, j.model, j.tools.join()]), [[text, "claude", "opus", ""], [picture, "codex", "", "image"]]);
  assert.equal((await store.job(elsewhere)).status, "queued");
  assert.ok((await store.connection(id)).info.can);
  // an empty answer is a failure; a picture with no text is an answer
  await call({ action: "finish", id: text, output: "  " });
  assert.equal((await store.job(text)).status, "failed");
  await call({ action: "finish", id: picture, output: "", images: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }, { type: "image", source: { type: "url", url: "http://x" } }] });
  assert.equal((await store.job(picture)).images.length, 1);
  // the plan's limit: no work until its reset (clamped), with the message kept
  const next = await ai.submit({ user: 7, prompt: "again" });
  const [job] = (await poll()).jobs;
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  await call({ action: "finish", id: job.id, output: "", error: "limit reached", limited: true, resetsAt });
  const conn = await store.connection(id);
  assert.equal(conn.limitedUntil, Date.parse(resetsAt));
  assert.equal(conn.limitMessage, "limit reached");
  assert.equal(job.id, next);
  await ai.submit({ user: 7, prompt: "waits" });
  const paused = await poll();
  assert.equal(paused.status, "limited");
  assert.equal(paused.jobs.length, 0);
  const [mine] = await ai.computers(7);
  assert.equal(mine.limited, true);
  assert.deepEqual(mine.can.codex, ["web", "input", "image"]);
  assert.equal(await ai.ready(7), null);
  // the owner says it came back early: this same poll hands the waiting work, and hitting it again pauses anew
  const info = INFO;
  const again = (await call({ action: "poll", free: 4, running: [], info, retry: true })).body;
  assert.equal(again.status, "active");
  assert.equal(again.limitedUntil, null);
  assert.equal(again.jobs.length, 1);
  assert.equal((await store.connection(id)).limitedUntil, 0);
  await call({ action: "finish", id: again.jobs[0].id, output: "", error: "limit reached", limited: true, resetsAt });
  assert.equal((await poll()).status, "limited");
});

test("follow: text as it is written, pictures handed over once, cancel on stop, keepWaiting, no_worker", async () => {
  const { ai, store, call, poll } = await app();
  await poll(); // seen now, so it is online
  assert.equal((await ai.ready(7, { tools: ["image"] })).engine, "codex");
  assert.equal(await ai.ready(7, { engine: "gemini" }), null);

  const seen = [];
  const streaming = (async () => { for await (const e of ai.stream({ user: 7, prompt: "p" }, { every: 20 })) if (e.type !== "waiting") seen.push(e); })();
  await new Promise((r) => setTimeout(r, 60));
  const [job] = (await poll()).jobs;
  await call({ action: "progress", id: job.id, output: "สวัส" });
  await new Promise((r) => setTimeout(r, 80));
  await call({ action: "progress", id: job.id, output: "สวัสดี" });
  await new Promise((r) => setTimeout(r, 80));
  await call({ action: "finish", id: job.id, output: "สวัสดีครับ", engine: "claude", model: "claude-opus" });
  await streaming;
  assert.deepEqual(seen.filter((e) => e.type === "text").map((e) => e.text).join(""), "สวัสดีครับ");
  assert.equal(seen.at(-1).type, "done");
  assert.equal(seen.at(-1).model, "claude-opus");

  const drawing = ai.run({ user: 7, prompt: "draw", tools: ["image"] }, { every: 20 });
  await new Promise((r) => setTimeout(r, 60));
  const [pic] = (await poll()).jobs;
  await call({ action: "finish", id: pic.id, output: "a house", images: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] });
  const made = await drawing;
  assert.equal(made.images[0].source.data, PNG);
  assert.equal((await store.job(made.id)).images.length, 0);

  // stopping early cancels it, and the computer is told to stop at its next poll
  const controller = new AbortController();
  const cancelled = ai.run({ user: 7, prompt: "long" }, { every: 20, signal: controller.signal });
  await new Promise((r) => setTimeout(r, 60));
  const [long] = (await poll()).jobs;
  controller.abort();
  await assert.rejects(cancelled, (e) => e instanceof AiWorkerError && e.code === "cancelled");
  assert.deepEqual((await call({ action: "poll", free: 0, running: [long.id], info: INFO })).body.stop, [long.id]);

  // nobody takes it: no_worker after `wait`, unless keepWaiting says to go on
  await assert.rejects(ai.run({ user: 7, prompt: "x", engine: "gemini" }, { wait: 50, every: 20 }), (e) => e.code === "no_worker");
  let asked = 0;
  const patient = ai.run({ user: 7, prompt: "y" }, { wait: 30, maxWait: 5_000, every: 20, keepWaiting: () => { asked += 1; return true; } });
  await new Promise((r) => setTimeout(r, 150));
  const [late] = (await poll()).jobs;
  await call({ action: "finish", id: late.id, output: "ok" });
  assert.equal((await patient).output, "ok");
  assert.ok(asked > 0);
});

test("link for an app's own page: parse the request, allow, trade the code with the PKCE verifier", async () => {
  const { ai } = await app();
  const verifier = "v".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = { name: "OFFICE<PC>", challenge, state: "st4te", callback: "http://127.0.0.1:5555/callback" };
  assert.equal(ai.parseLinkRequest({ ...query, callback: "https://evil.example/callback" }), null);
  assert.equal(ai.parseLinkRequest(query).name, "OFFICEPC");
  const denied = new URL(await ai.allowLink({ user: 7, request: query, decision: "deny" }));
  assert.equal(denied.searchParams.get("error"), "denied");
  const back = new URL(await ai.allowLink({ user: 7, userLabel: "a@b.c", request: query }));
  assert.equal(back.searchParams.get("state"), "st4te");
  const code = back.searchParams.get("code");
  assert.equal((await ai.handle({ body: { action: "link", code, verifier: "wrong" } })).status, 400);
  const linked = await ai.handle({ body: { action: "link", code, verifier } });
  assert.equal(linked.status, 400, "a code is used once, even after a wrong verifier");
  const again = new URL(await ai.allowLink({ user: 7, request: query })).searchParams.get("code");
  const ok = await ai.handle({ body: { action: "link", code: again, verifier } });
  assert.equal(ok.status, 200);
  assert.match(ok.body.token, /^hdw_/);
  const mine = await ai.computers(7);
  assert.ok(mine.some((c) => c.name === "OFFICEPC"));
});

test("prune removes old jobs", async () => {
  const { ai, store } = await app();
  const id = await ai.submit({ user: 7, prompt: "old" });
  await store.updateJob(id, { createdAt: Date.now() - 30 * 86_400_000 });
  await ai.prune({ days: 14 });
  assert.equal(await store.job(id), null);
});

/** A store whose computers have uuids (an app with its own tables), not numbers. */
class UuidStore extends MemoryStore {
  constructor() { super(); this.u = new Map(); }
  async addConnection(conn) { const id = `0000000${this.u.size + 1}-4a5b-4c6d-8e9f-0123456789ab`; this.u.set(id, { ...conn, id }); return id; }
  async connectionByToken(hash) { for (const c of this.u.values()) if (c.tokenHash === hash) return { ...c }; return null; }
  async connection(id) { const c = this.u.get(String(id)); return c ? { ...c } : null; }
  async updateConnection(id, patch) { const c = this.u.get(String(id)); if (c) Object.assign(c, patch); }
  async connections(user) { return [...this.u.values()].filter((c) => c.user === String(user)).map((c) => ({ ...c })); }
  async runningJobs(connectionId) { return [...this.j.values()].filter((j) => j.status === "running" && j.claimedBy === connectionId).map((j) => structuredClone(j)); }
}

test("computers with uuids: a job for one computer goes to it alone, and it keeps and finishes it", async () => {
  const store = new UuidStore();
  const ai = new AiWorker({ name: "App", linkUrl: "http://localhost/link", store, hashToken: hex });
  const ids = [];
  for (const name of ["A", "B"]) ids.push(await store.addConnection({ user: "7", name, tokenHash: hex(`hdw_${name}`), status: "active", info: {}, seenAt: 0, limitedUntil: 0 }));
  const as = (name) => (body) => ai.handle({ body, authorization: `Bearer hdw_${name}` });
  const [a, b] = [as("A"), as("B")];
  const poll = async (call, running = []) => (await call({ action: "poll", free: 2, running, info: INFO })).body;
  await poll(a);
  await poll(b);
  assert.equal((await ai.ready(7, { computer: ids[1] })).id, ids[1]);
  const job = await ai.submit({ user: 7, prompt: "p", computer: ids[1] });
  assert.deepEqual((await poll(a)).jobs, []);
  const [taken] = (await poll(b)).jobs;
  assert.equal(taken.id, job);
  assert.deepEqual((await poll(b, [job])).stop, []); // still its own
  assert.deepEqual((await poll(a, [job])).stop, [job]); // not A's
  assert.equal((await b({ action: "progress", id: job, output: "so far" })).body.keep, true);
  assert.equal((await a({ action: "progress", id: job, output: "not mine" })).body.keep, false);
  await b({ action: "finish", id: job, output: "done" });
  assert.equal((await ai.job(job)).status, "done");
});
