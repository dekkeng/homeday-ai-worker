import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WORK } from "../paths.mjs";
import { urlsIn, verifyUrls } from "../sources.mjs";
import { findBin, onLines, run, runSync, wantsWeb, withoutKeys } from "./common.mjs";

/**
 * Codex CLI (`codex exec`) under the ChatGPT plan it is signed in with (Plus / Pro / Business). It runs in a
 * read-only sandbox in an empty folder without the user's own config.toml (no MCP servers, plugins or rules of
 * theirs), with the shell, code tools and image viewer turned off, web search only when the job asks for it, and
 * image generation only for a job with "image" in its tools: the pictures Codex makes are sent back with the answer
 * and removed from this computer. Pictures are written to a
 * folder of their own for the run (Codex takes images as files) and removed when it ends; PDFs are not supported
 * by Codex and are left out with a note. Codex does not report which pages its search returned, so the addresses
 * the answer cites are opened to check they exist, and only those count as seen.
 */
export const ID = "codex";
export const LABEL = "Codex (ChatGPT)";
export const PLAN = "แพ็กเกจ ChatGPT Plus / Pro";
export const PACKAGE = "@openai/codex";
export const CAN = ["web", "input", "image"];
export const LOGIN = ["login"];

/** Model names to suggest in the settings: the ones Codex lists for this account (CODEX_HOME/models_cache.json). */
export function suggestModels() {
  try {
    const cache = JSON.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"), "utf8"));
    return (Array.isArray(cache.models) ? cache.models : []).filter((m) => m?.slug && m.visibility !== "hide").map((m) => String(m.slug)).slice(0, 30);
  } catch {
    return [];
  }
}

export function find() {
  return findBin(
    [
      process.env.CODEX_BIN,
      process.env.APPDATA && join(process.env.APPDATA, "npm", "node_modules", "@openai", "codex", "bin", "codex.js"),
      join(homedir(), ".local", "bin", "codex"),
      "/usr/local/bin/codex",
      "/opt/homebrew/bin/codex",
    ],
    "codex",
    (modules) => join(modules, "@openai", "codex", "bin", "codex.js"),
  );
}

const env = () => withoutKeys(["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"]);

export function status(bin) {
  const version = runSync(bin, ["--version"], { env: env() });
  const login = runSync(bin, ["login", "status"], { env: env() });
  const said = `${login.stdout || ""}${login.stderr || ""}`.trim();
  const loggedIn = login.status === 0 && /logged in/i.test(said) && !/not logged in/i.test(said);
  const apiKey = /api key/i.test(said);
  return {
    version: (version.stdout || "").trim().split(/\s/).pop() || "?",
    loggedIn,
    plan: loggedIn ? (apiKey ? "API key" : "ChatGPT") : "",
    method: said.split(/\r?\n/)[0] || "",
    account: (said.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [""])[0],
    warning: apiKey ? "Codex ล็อกอินด้วย API key ซึ่งเสียค่า API: ใช้ codex logout แล้ว codex login (เลือก Sign in with ChatGPT) แทน" : "",
    login: "codex login",
  };
}

/** Everything a web search item carries that looks like a link (formats differ between Codex versions). */
function itemUrls(value, into, depth = 0) {
  if (depth > 5 || !value) return;
  if (typeof value === "string") { if (/^https?:\/\//.test(value)) into.add(value); return; }
  if (Array.isArray(value)) { for (const item of value) itemUrls(item, into, depth + 1); return; }
  if (typeof value === "object") for (const item of Object.values(value)) itemUrls(item, into, depth + 1);
}

/** The job may create pictures ("image" in its tools). */
export const wantsImage = (job) => (Array.isArray(job.tools) ? job.tools : []).includes("image");

const MEDIA = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
/** The pictures Codex made in this run (CODEX_HOME/generated_images/<thread>/), as image blocks; their folder is removed. */
export function takeImages(thread, home = process.env.CODEX_HOME || join(homedir(), ".codex")) {
  if (!thread || /[\/.]/.test(thread)) return [];
  const folder = join(home, "generated_images", thread);
  if (!existsSync(folder)) return [];
  const images = [];
  try {
    for (const name of readdirSync(folder).sort()) {
      const type = MEDIA[name.split(".").pop().toLowerCase()];
      if (type) images.push({ type: "image", source: { type: "base64", media_type: type, data: readFileSync(join(folder, name)).toString("base64") } });
    }
  } catch { /* ignore */ }
  try { rmSync(folder, { recursive: true, force: true }); } catch { /* ignore */ }
  return images.slice(0, 8);
}

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** The job's content blocks as one prompt, with pictures saved for --image (in the order the prompt names them). */
function promptOf(job, input, dir) {
  const parts = [];
  if (job.system) parts.push(`<instructions>\n${job.system}\n</instructions>`);
  if (job.prompt) parts.push(job.prompt);
  if (wantsImage(job)) parts.push("(You can create pictures with your image generation tool. Every picture you create is sent back with your answer, so do not describe where it was saved.)");
  const images = [];
  let skipped = 0;
  for (const block of input || []) {
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "image" && EXT[block.source?.media_type]) {
      const file = join(dir, `image-${images.length + 1}.${EXT[block.source.media_type]}`);
      writeFileSync(file, Buffer.from(block.source.data, "base64"));
      images.push(file);
      parts.push(`[รูปแนบที่ ${images.length}]`);
    } else if (block.type === "document" || block.type === "image") {
      skipped += 1;
      parts.push("[ไฟล์แนบที่เปิดไม่ได้ในระบบนี้: ข้าม]");
    }
  }
  return { prompt: parts.join("\n\n"), images, skipped };
}

export function runJob(bin, job, ctx) {
  return new Promise((resolve) => {
    const dir = join(WORK, `codex-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    const lastFile = join(dir, "last-message.txt");
    const web = wantsWeb(job);
    const { prompt, images } = promptOf(job, ctx.input, dir);
    const model = job.model && job.model !== "default" ? job.model : "";
    const draw = wantsImage(job);
    const args = ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--color", "never",
      "--sandbox", "read-only", "--cd", dir, "--output-last-message", lastFile];
    for (const feature of ["shell_tool", "unified_exec", "shell_snapshot", "apps", "plugins", "view_image", "memories", ...(draw ? [] : ["image_generation"])]) args.push("--disable", feature);
    if (model) args.push("--model", model);
    if (web) args.push("-c", "tools.web_search=true", "-c", 'web_search="live"');
    if (images.length) args.push(`--image=${images.join(",")}`);
    args.push("-");
    const child = run(bin, args, { cwd: dir, env: env() });
    let stopped = "";
    ctx.register((reason) => { stopped = reason; child.kill(); });
    let text = "";
    let failure = "";
    let usage = {};
    let usedModel = model || "codex";
    let stderr = "";
    let searches = 0;
    let thread = "";
    const sources = new Set();
    const flush = onLines(child.stdout, (line) => {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      // the current format: thread / turn / item events
      if (event.type === "thread.started" && event.thread_id) thread = String(event.thread_id);
      const item = event.item;
      if (event.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") { text = item.text; ctx.onText(text); }
      if ((event.type === "item.completed" || event.type === "item.started") && item?.type === "web_search") {
        if (event.type === "item.completed") searches += 1;
        itemUrls(item, sources);
      }
      if (event.type === "turn.completed" && event.usage) usage = event.usage;
      if (event.type === "turn.failed") failure = String(event.error?.message || "Codex ทำไม่สำเร็จ");
      if (event.type === "error" && event.message) failure = String(event.message);
      if (event.type === "thread.started" && event.model) usedModel = event.model;
      // older versions: { msg: { type, … } }
      const msg = event.msg;
      if (msg?.type === "agent_message" && typeof msg.message === "string") { text = msg.message; ctx.onText(text); }
      if (msg?.type === "task_complete" && typeof msg.last_agent_message === "string") text = msg.last_agent_message;
      if (msg?.type === "web_search_end") { searches += 1; itemUrls(msg, sources); }
      if (msg?.type === "token_count" && msg.info) usage = msg.info;
      if (msg?.type === "error" && msg.message) failure = String(msg.message);
      if (msg?.type === "session_configured" && msg.model) usedModel = msg.model;
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
    child.on("error", (error) => { stderr += `\n${error.message}`; });
    child.on("close", async (code) => {
      flush();
      let output = text.trim();
      try { output = readFileSync(lastFile, "utf8").trim() || output; } catch { /* no file: the streamed text */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      const made = draw ? takeImages(thread) : [];
      if (made.length && !output) output = "(สร้างรูปแล้ว)";
      // a Codex too old for the lock-down flags: say so, never run it without them
      const tooOld = !output && /unexpected argument|unrecognized|unknown (option|feature)/i.test(stderr) && /ignore-user-config|ignore-rules|ephemeral|--disable|feature/i.test(stderr);
      const error = stopped || failure || (tooOld ? "Codex บนเครื่องนี้เก่าเกินไป: กดอัปเดต Codex ในหน้าสถานะ (หรือ npm install -g @openai/codex@latest)" : "")
        || (!output ? stderr.trim() || `codex จบด้วยรหัส ${code} โดยไม่มีข้อความ` : "");
      // the addresses the answer cites, checked by opening them
      if (!error && web) for (const url of await verifyUrls(urlsIn(output).filter((url) => !sources.has(url)))) sources.add(url);
      resolve({ output: error ? "" : output, error, detail: stderr, usage, model: usedModel, sources: [...sources], searches, images: error ? [] : made });
    });
  });
}
