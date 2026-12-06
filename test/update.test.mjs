import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "hdw-update-"));
process.env.HOMEDAY_AI_WORKER_HOME = join(temp, "home");
const { install, latestRelease, newer, replaceFiles } = await import("../src/update.mjs");
const { setQuiet } = await import("../src/log.mjs");
setQuiet(true);

const tar = process.platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";

/** A release tarball the way GitHub makes one: everything under one top folder. */
function tarball(version, { broken = false } = {}) {
  const src = join(temp, `src-${version}${broken ? "-broken" : ""}`);
  const top = join(src, "owner-homeday-ai-worker-abc123");
  mkdirSync(join(top, "bin"), { recursive: true });
  mkdirSync(join(top, "src"), { recursive: true });
  writeFileSync(join(top, "package.json"), JSON.stringify({ name: "homeday-ai-worker", version }));
  writeFileSync(join(top, "bin", "homeday-ai-worker.mjs"), broken ? "this is not javascript(" : `console.log(${JSON.stringify(version)});\n`);
  writeFileSync(join(top, "src", "new.mjs"), `export const v = ${JSON.stringify(version)};\n`);
  const out = join(temp, `release-${version}${broken ? "-broken" : ""}.tar.gz`);
  const r = spawnSync(tar, ["-czf", out, "owner-homeday-ai-worker-abc123"], { cwd: src, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(out);
}

function releaseServer(files) {
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === "/latest") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ tag_name: `v${files.version}`, assets: [{ name: "notes.txt", browser_download_url: `${base}/nope` }, { name: "homeday-ai-worker.tar.gz", browser_download_url: `${base}/tarball` }], html_url: "https://example.test/r", body: "notes" })); return; }
    if (req.url === "/tarball") { res.writeHead(302, { Location: `${base}/codeload` }); res.end(); return; }
    if (req.url === "/codeload") { res.writeHead(200); res.end(files.tarball); return; }
    res.writeHead(404); res.end();
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, url: `http://127.0.0.1:${server.address().port}/latest` })));
}

function oldRoot() {
  const root = mkdtempSync(join(temp, "root-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "homeday-ai-worker", version: "1.0.0" }));
  writeFileSync(join(root, "bin", "homeday-ai-worker.mjs"), 'console.log("1.0.0");\n');
  writeFileSync(join(root, "src", "dropped.mjs"), "export {};\n");
  writeFileSync(join(root, "mine.txt"), "the user's own file");
  return root;
}

test("compares versions by number", () => {
  assert.equal(newer("1.0.10", "1.0.9"), true);
  assert.equal(newer("v1.1.0", "1.0.99"), true);
  assert.equal(newer("1.0.0", "1.0.0"), false);
  assert.equal(newer("0.9.9", "1.0.0"), false);
});

test("downloads a release, checks it starts, and puts its files in place", async () => {
  const { server, url } = await releaseServer({ version: "1.2.0", tarball: tarball("1.2.0") });
  try {
    const release = await latestRelease({ url });
    assert.equal(release.version, "1.2.0");
    const root = oldRoot();
    await install(release, { root, dir: join(temp, "stage-ok") });
    assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "1.2.0");
    assert.ok(existsSync(join(root, "src", "new.mjs")));
    assert.ok(!existsSync(join(root, "src", "dropped.mjs")), "a file the new version dropped goes");
    assert.equal(readFileSync(join(root, "mine.txt"), "utf8"), "the user's own file");
    assert.ok(!existsSync(join(temp, "stage-ok")), "the download is cleaned up");
  } finally {
    server.close();
  }
});

test("a release that does not start, or is another version, changes nothing", async () => {
  const broken = await releaseServer({ version: "1.3.0", tarball: tarball("1.3.0", { broken: true }) });
  const wrong = await releaseServer({ version: "1.4.0", tarball: tarball("1.2.0") });
  try {
    const root = oldRoot();
    await assert.rejects(install(await latestRelease({ url: broken.url }), { root, dir: join(temp, "stage-broken") }), /เปิดไม่ขึ้น/);
    await assert.rejects(install(await latestRelease({ url: wrong.url }), { root, dir: join(temp, "stage-wrong") }), /ไม่ใช่ homeday-ai-worker 1\.4\.0/);
    assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "1.0.0");
    assert.ok(existsSync(join(root, "src", "dropped.mjs")));
  } finally {
    broken.server.close();
    wrong.server.close();
  }
});

test("never overwrites a git checkout, and refuses plain http elsewhere", async () => {
  const root = oldRoot();
  mkdirSync(join(root, ".git"));
  assert.throws(() => replaceFiles(join(temp, "nowhere"), root), /git/);
  await assert.rejects(latestRelease({ url: "http://example.com/latest" }), /https/);
  const bare = createServer((req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ tag_name: "v9.0.0", assets: [] })); });
  await new Promise((r) => bare.listen(0, "127.0.0.1", r));
  await assert.rejects(latestRelease({ url: `http://127.0.0.1:${bare.address().port}/latest` }), /ไม่มีไฟล์ homeday-ai-worker\.tar\.gz/);
  bare.close();
});
