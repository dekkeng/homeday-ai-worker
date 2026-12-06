import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOMEDAY_AI_WORKER_HOME = mkdtempSync(join(tmpdir(), "hdw-uninstall-"));
const { removeCommand } = await import("../src/uninstall.mjs");

const win = process.platform === "win32";
/** npm's layout under a prefix: where packages and their commands go. */
const layout = (prefix) => ({ modules: win ? join(prefix, "node_modules") : join(prefix, "lib", "node_modules"), bin: win ? prefix : join(prefix, "bin") });

test("removes the homeday-ai-worker command npm made, never the folder it links to, nor other packages", () => {
  const temp = mkdtempSync(join(tmpdir(), "hdw-prefix-"));
  const program = join(temp, "program");
  mkdirSync(join(program, "bin"), { recursive: true });
  writeFileSync(join(program, "package.json"), JSON.stringify({ name: "homeday-ai-worker" }));
  writeFileSync(join(program, "bin", "homeday-ai-worker.mjs"), "");

  // npm install -g <folder>: a link (a junction on Windows) and the command shims
  const linked = layout(join(temp, "linked"));
  mkdirSync(linked.modules, { recursive: true });
  mkdirSync(linked.bin, { recursive: true });
  symlinkSync(program, join(linked.modules, "homeday-ai-worker"), win ? "junction" : "dir");
  const shims = win ? ["homeday-ai-worker", "homeday-ai-worker.cmd", "homeday-ai-worker.ps1"] : ["homeday-ai-worker"];
  for (const s of shims) writeFileSync(join(linked.bin, s), "shim");
  // another package that happens to sit next to it
  mkdirSync(join(linked.modules, "something-else"));
  writeFileSync(join(linked.modules, "something-else", "package.json"), JSON.stringify({ name: "something-else" }));
  // a copy (npm install -g of a tarball) under another prefix, and a folder of that name that is not ours
  const copied = layout(join(temp, "copied"));
  mkdirSync(join(copied.modules, "homeday-ai-worker"), { recursive: true });
  writeFileSync(join(copied.modules, "homeday-ai-worker", "package.json"), JSON.stringify({ name: "homeday-ai-worker" }));
  const foreign = layout(join(temp, "foreign"));
  mkdirSync(join(foreign.modules, "homeday-ai-worker"), { recursive: true });
  writeFileSync(join(foreign.modules, "homeday-ai-worker", "package.json"), JSON.stringify({ name: "not-it" }));

  const removed = removeCommand({ roots: [join(temp, "linked"), join(temp, "copied"), join(temp, "foreign"), join(temp, "missing")] });
  assert.ok(!existsSync(join(linked.modules, "homeday-ai-worker")), "the link goes");
  for (const s of shims) assert.ok(!existsSync(join(linked.bin, s)), `${s} goes`);
  assert.ok(existsSync(join(program, "bin", "homeday-ai-worker.mjs")), "the program folder it linked to stays");
  assert.ok(existsSync(join(linked.modules, "something-else", "package.json")), "other packages stay");
  assert.ok(!existsSync(join(copied.modules, "homeday-ai-worker")), "a copy goes");
  assert.ok(existsSync(join(foreign.modules, "homeday-ai-worker", "package.json")), "a folder that is not ours stays");
  assert.equal(removed.length, 2 + shims.length);
});
