import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { WORK } from "../paths.mjs";
import { urlsIn, verifyUrls } from "../sources.mjs";
import { cachedList, findBin, npmGlobalFile, onLines, run, runSync, wantsWeb, withoutKeys } from "./common.mjs";

/**
 * Gemini CLI (`gemini -p`, headless) under a company's Google account (Gemini Code Assist Standard / Enterprise). Google
 * ended it for personal accounts, Google AI Pro / Ultra included, on 18 June 2026: those use antigravity.mjs. A company
 * account names its Google Cloud project in GOOGLE_CLOUD_PROJECT, which is how the two are told apart here.
 *
 * It runs in an empty folder of its own for the job; a policy file denies the shell, writing files and memory, and
 * web search unless the job asks for it. The user's MCP servers are not loaded. Pictures and PDFs are written to that
 * folder and named in the prompt with @, which is how Gemini CLI attaches files.
 */
export const ID = "gemini";
export const LABEL = "Gemini CLI";
export const PLAN = "บัญชี Google ขององค์กร (Gemini Code Assist)";
export const PACKAGE = "@google/gemini-cli";
export const CAN = ["web", "input"];
export const LOGIN = [];

export function find() {
  return findBin(
    [process.env.GEMINI_BIN, npmGlobalFile("@google", "gemini-cli", "bundle", "gemini.js"), "/usr/local/bin/gemini", "/opt/homebrew/bin/gemini"],
    "gemini",
    (modules) => join(modules, "@google", "gemini-cli", "bundle", "gemini.js"),
  );
}

const companyProject = () => Boolean(process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT_ID);

const env = () => ({
  ...withoutKeys(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"]),
  GEMINI_CLI_TRUST_WORKSPACE: "true",
  NO_COLOR: "1",
});

/** Signed in with a company's Google account: the cached sign-in Gemini CLI keeps in ~/.gemini, and its project. */
function signedIn() {
  const dir = join(process.env.GEMINI_CLI_HOME || homedir(), ".gemini");
  if (existsSync(join(dir, "oauth_creds.json"))) {
    if (companyProject()) return { ok: true, method: "Google" };
    return { ok: false, method: "Google", warning: "Google เลิกให้บัญชีส่วนตัว (รวม Google AI Pro / Ultra) ใช้ Gemini CLI แล้วตั้งแต่ 18 มิ.ย. 2026: ใช้ Google Antigravity แทน • บัญชีองค์กรให้ตั้ง GOOGLE_CLOUD_PROJECT" };
  }
  try {
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    const type = String(settings?.security?.auth?.selectedType || settings?.selectedAuthType || "");
    if (/api|vertex/i.test(type)) return { ok: false, method: type, warning: `Gemini CLI ตั้งให้ใช้ ${type} ซึ่งเสียค่า API: รัน gemini แล้วเลือก Sign in with Google แทน` };
    return { ok: false, method: type };
  } catch {
    return { ok: false, method: "" };
  }
}

export function status(bin) {
  const version = runSync(bin, ["--version"], { env: env() });
  const auth = signedIn();
  return {
    version: (version.stdout || "").trim().split(/\s/).pop() || "?",
    loggedIn: auth.ok,
    plan: auth.ok ? "Google" : "",
    account: "",
    method: auth.method,
    warning: auth.warning || "",
    login: "gemini (เลือก Sign in with Google ด้วยบัญชีองค์กร)",
  };
}

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf" };
const POLICY = (web) => [
  ...["run_shell_command", "write_file", "replace", "edit", "save_memory", "write_todos", "delegate_to_agent", ...(web ? [] : ["google_web_search", "web_fetch"])]
    .map((tool) => `[[rule]]\ntoolName = "${tool}"\ndecision = "deny"\npriority = 900\n`),
].join("\n");

/** Runs one job (see claude.mjs for ctx and what it resolves). */
/** The models Gemini CLI offers (`gemini models list -o json`, about 2 s), read once per version. */
export function suggestModels(bin, status) {
  return cachedList(`gemini ${bin} ${status?.version || ""}`, () => {
    const out = String(runSync(bin, ["models", "list", "-o", "json"], { env: env(), cwd: tmpdir(), timeout: 20_000 }).stdout || "");
    const list = JSON.parse(out.slice(out.indexOf("[")));
    return Array.isArray(list) ? list.map((m) => m?.id || m?.modelId) : [];
  });
}

export function runJob(bin, job, ctx) {
  return new Promise((resolve) => {
    const dir = join(WORK, `gemini-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    const web = wantsWeb(job);
    const policy = join(dir, ".policy.toml");
    writeFileSync(policy, POLICY(web));
    const parts = [];
    if (job.system) parts.push(`<instructions>\n${job.system}\n</instructions>`);
    if (job.prompt) parts.push(job.prompt);
    let n = 0;
    for (const block of ctx.input || []) {
      if (block.type === "text") parts.push(block.text);
      else if (EXT[block.source?.media_type]) {
        const name = `file-${++n}.${EXT[block.source.media_type]}`;
        writeFileSync(join(dir, name), Buffer.from(block.source.data, "base64"));
        parts.push(`@${name}`);
      }
    }
    const model = job.model && job.model !== "default" ? job.model : "";
    const args = ["-p", "", "--skip-trust", "--output-format", "stream-json", "--policy", policy, "--allowed-mcp-server-names", "none"];
    if (model) args.push("--model", model);
    const child = run(bin, args, { cwd: dir, env: env() });
    let stopped = "";
    ctx.register((reason) => { stopped = reason; child.kill(); });
    let text = "";
    let failure = "";
    let usage = {};
    let usedModel = model || "gemini";
    let stderr = "";
    let searches = 0;
    const sources = new Set();
    const flush = onLines(child.stdout, (line) => {
      if (!line.trim().startsWith("{")) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "init" && event.model) usedModel = event.model;
      if (event.type === "message" && event.role === "assistant" && typeof event.content === "string") {
        text = event.delta ? text + event.content : event.content;
        ctx.onText(text);
      }
      if (event.type === "tool_use" && /search/i.test(String(event.tool_name || ""))) searches += 1;
      if (event.type === "tool_result" && typeof event.output === "string") for (const url of urlsIn(event.output)) sources.add(url);
      if (event.type === "error" && event.message) failure = String(event.message);
      if (event.type === "result") {
        if (event.stats) usage = event.stats;
        if (event.status === "error") failure = String(event.error?.message || failure || "Gemini ทำไม่สำเร็จ");
      }
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
    child.stdin.on("error", () => undefined);
    child.stdin.end(parts.join("\n\n"));
    child.on("error", (error) => { stderr += `\n${error.message}`; });
    child.on("close", async (code) => {
      flush();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      const output = text.trim();
      const error = stopped || failure || (!output ? stderr.trim().split(/\r?\n/).slice(-3).join(" ") || `gemini จบด้วยรหัส ${code} โดยไม่มีข้อความ` : "");
      if (!error && web) for (const url of await verifyUrls(urlsIn(output).filter((url) => !sources.has(url)))) sources.add(url);
      resolve({ output: error ? "" : output, error, detail: stderr, usage, model: usedModel, sources: [...sources], searches, images: [] });
    });
  });
}
