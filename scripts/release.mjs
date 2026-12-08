#!/usr/bin/env node
/*
 * npm run release: publishes the version in package.json, v<version>, as a GitHub release of this repo (public),
 * with two files:
 *   homeday-ai-worker.zip     what the apps' "ดาวน์โหลด" buttons link to, always the latest:
 *                             https://github.com/dekkeng/homeday-ai-worker/releases/latest/download/homeday-ai-worker.zip
 *   homeday-ai-worker.tar.gz  what running workers update themselves from within 6 hours (src/update.mjs)
 * on the tag v<version>. Raise "version" in package.json, commit and push first.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DIST_REPO = "dekkeng/homeday-ai-worker";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryRun = (cmd, args) => { try { return run(cmd, args); } catch { return null; } };
const fail = (text) => { console.error(text); process.exit(1); };

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const tag = `v${version}`;
if (run("git", ["status", "--porcelain"])) fail("มีไฟล์ที่ยังไม่ได้ commit: commit ก่อน");
run("git", ["fetch", "--tags", "--quiet"]);
if (run("git", ["tag", "--list", tag])) fail(`มี ${tag} แล้ว: แก้ "version" ใน package.json เป็นเลขใหม่ก่อน`);
if (tryRun("gh", ["release", "view", tag, "-R", DIST_REPO, "--json", "tagName"])) fail(`${DIST_REPO} มี ${tag} แล้ว`);
const head = run("git", ["rev-parse", "HEAD"]);
if (tryRun("git", ["rev-parse", "@{u}"]) !== head) fail("ยังไม่ได้ push commit ล่าสุด: git push ก่อน");

// git archive keeps the CRLF install.cmd / install.ps1 need on Windows (.gitattributes)
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const zip = join(dist, "homeday-ai-worker.zip");
const tgz = join(dist, "homeday-ai-worker.tar.gz");
run("git", ["archive", "--format=zip", "--prefix=homeday-ai-worker/", "-o", zip, "HEAD"]);
run("git", ["archive", "--format=tar.gz", "--prefix=homeday-ai-worker/", "-o", tgz, "HEAD"]);
// the server SDKs, each as one download with a name that stays the same (…/releases/latest/download/<name>)
const sdkJs = join(dist, "homeday-ai-worker-server.tgz");
// npm installs a .tgz whose top folder is "package/": git archive of the sdk/js folder alone
run("git", ["archive", "--format=tar.gz", "--prefix=package/", "-o", sdkJs, "HEAD:sdk/js"]);
const sdkPy = join(dist, "homeday_ai_worker.py");
const sdkPhp = join(dist, "AiWorker.php");
copyFileSync(join(root, "sdk", "python", "homeday_ai_worker.py"), sdkPy);
copyFileSync(join(root, "sdk", "php", "src", "AiWorker.php"), sdkPhp);

// what changed since the last release, from this repo's history
const previous = tryRun("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD"]);
const changes = run("git", ["log", "--no-merges", "--format=- %s", "-n", "30", ...(previous ? [`${previous}..HEAD`] : [])]);
const notes = join(dist, "notes.md");
writeFileSync(notes, `${changes || "- (ไม่มีรายการ)"}\n\nดาวน์โหลด: homeday-ai-worker.zip แตกไฟล์แล้วดับเบิลคลิก install.cmd • worker ที่ติดตั้งแล้วอัปเดตเองภายใน 6 ชั่วโมง\n`);

run("git", ["tag", "-a", tag, "-m", tag, head]);
run("git", ["push", "origin", tag]);
console.log(run("gh", ["release", "create", tag, zip, tgz, sdkJs, sdkPy, sdkPhp, "-R", DIST_REPO, "--title", tag, "--notes-file", notes]));
console.log(`ออก ${tag} แล้ว • ลิงก์ดาวน์โหลด: https://github.com/${DIST_REPO}/releases/latest/download/homeday-ai-worker.zip`);
