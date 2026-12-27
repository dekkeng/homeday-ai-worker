import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WORK } from "../paths.mjs";
import { urlsIn, verifyUrls } from "../sources.mjs";
import { cachedList, findBin, onLines, run, runSync, wantsWeb, withoutKeys } from "./common.mjs";

/**
 * Google Antigravity CLI (`agy`) under the Google account it is signed in with (free, Google AI Pro / Ultra): what
 * Google gives personal accounts in place of Gemini CLI. A job runs over its ACP server (`agy acp`, JSON-RPC on
 * stdin/stdout) and not `agy -p`, because only ACP takes pictures and PDFs inside the message. With `-p` the model
 * needs the file-reading tool for them, and that tool can be led out of the job's folder ("folder/../other").
 *
 * The job's agent has no tools (web search when the job asks for it): permission rules alone do not stop web search,
 * and a rule the user made for themselves would count too. --gemini-dir gives it a data folder inside the job's own,
 * so the user's settings, MCP servers and GEMINI.md are not read, and the conversation is deleted with the job. The
 * sign-in is in the system credential store and still works.
 */
export const ID = "antigravity";
export const LABEL = "Google Antigravity";
export const PLAN = "บัญชี Google (ฟรี / Google AI Pro / Ultra)";
export const PACKAGE = "";
export const DOWNLOAD = "https://antigravity.google/download/";
/** Google's own installer: it is not on npm. */
export const INSTALL = process.platform === "win32"
  ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "irm https://antigravity.google/cli/install.ps1 | iex"]]
  : ["bash", ["-c", "set -o pipefail; curl -fsSL https://antigravity.google/cli/install.sh | bash"]];
export const SELF_UPDATE = ["update"];
export const CAN = ["web", "input"];
export const LOGIN = ["login"];

/** No answer from the CLI at all for this long after it starts = it hangs (seen in some versions). */
const START_MS = Number(process.env.HOMEDAY_AI_WORKER_AGY_START_MS) || 90_000;

export function find() {
  return findBin(
    [process.env.AGY_BIN, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe"), join(homedir(), ".local", "bin", "agy")],
    "agy",
    () => "",
  );
}

const env = () => ({ ...withoutKeys(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_CLOUD_PROJECT", "AGY_ADC_AUTH"]), NO_COLOR: "1" });

export function status(bin) {
  const version = runSync(bin, ["--version"], { env: env() });
  const login = runSync(bin, ["login", "--status"], { env: env() });
  const said = `${login.stdout || ""}${login.stderr || ""}`;
  const apiKey = /api key/i.test(said);
  const loggedIn = login.status === 0 && !apiKey;
  return {
    version: ((version.stdout || "").match(/\d+\.\d+\.\d+(?:-[\w.]+)?/) || ["?"])[0],
    loggedIn,
    plan: loggedIn ? "Google" : "",
    account: loggedIn ? (said.match(/[^\s<>()]+@[^\s<>()]+\.\w+/) || [""])[0] : "",
    method: loggedIn ? "Google" : "",
    warning: apiKey ? "Antigravity ตั้งให้ใช้ API key ซึ่งเสียค่า API: รัน agy login แล้วเลือกบัญชี Google แทน" : "",
    login: "agy login",
  };
}

/** The models Antigravity offers (`agy models`: "<id><tab><name>" a line), read once per version. */
export function suggestModels(bin, status) {
  return cachedList(`antigravity ${bin} ${status?.version || ""}`, () =>
    String(runSync(bin, ["models"], { env: env(), timeout: 20_000 }).stdout || "").split(/\r?\n/).filter((line) => line.includes("\t")).map((line) => line.split("\t")[0]));
}

const AGENT = (web) => `---
name: worker
description: Answers one job.
tools: [${web ? "search_web" : ""}]
---
Answer the user's request yourself, completely, in your reply.
`;

/** A job's attachment as ACP content, or null for a kind the CLI does not take. */
function attachment(block, n) {
  const { media_type: mimeType = "", data = "" } = block.source || {};
  if (/^image\/(jpeg|png|webp|gif)$/.test(mimeType)) return { type: "image", mimeType, data };
  if (mimeType === "application/pdf") return { type: "resource", resource: { uri: `file:///file-${n}.pdf`, mimeType, blob: data } };
  return null;
}

/** Runs one job (see claude.mjs for ctx and what it resolves). */
export async function runJob(bin, job, ctx) {
  const dir = join(WORK, `antigravity-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, ".agents", "agents"), { recursive: true });
  const web = wantsWeb(job);
  writeFileSync(join(dir, ".agents", "agents", "worker.md"), AGENT(web));
  const prompt = [];
  if (job.system) prompt.push({ type: "text", text: `<instructions>\n${job.system}\n</instructions>` });
  if (job.prompt) prompt.push({ type: "text", text: job.prompt });
  for (const block of ctx.input || []) {
    const part = block.type === "text" ? { type: "text", text: block.text } : attachment(block, prompt.length + 1);
    if (part) prompt.push(part);
  }
  const wanted = job.model && job.model !== "default" ? job.model : "";

  const child = run(bin, ["acp", "--agent", "worker", "--gemini-dir", join(dir, "home")], { cwd: dir, env: env() });
  const closed = new Promise((done) => child.on("close", done));
  let stopped = "";
  ctx.register((reason) => { stopped = reason; child.kill(); });
  let text = "";
  let afterTool = false;
  let searches = 0;
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
  child.on("error", (error) => { stderr += `\n${error.message}`; });
  child.stdin.on("error", () => undefined);

  // JSON-RPC, one message a line, both ways
  const waiting = new Map();
  let lastId = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (method, params) => new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });
  const flush = onLines(child.stdout, (line) => {
    if (!line.trim().startsWith("{")) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message.method) {
      const reply = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reply?.reject(new Error([message.error.message, typeof message.error.data === "string" ? message.error.data : ""].filter(Boolean).join(": ") || "Antigravity ทำไม่สำเร็จ"));
      else reply?.resolve(message.result || {});
      return;
    }
    // whatever it asks this side for (a permission, a file, a terminal) is refused
    if (message.id !== undefined) {
      send(message.method === "session/request_permission" ? { id: message.id, result: { outcome: { outcome: "cancelled" } } } : { id: message.id, error: { code: -32601, message: "not available" } });
      return;
    }
    const update = message.params?.update;
    if (update?.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
      if (afterTool && text) text += "\n\n";
      afterTool = false;
      text += update.content.text;
      ctx.onText(text);
    }
    if (update?.sessionUpdate === "tool_call") {
      afterTool = true;
      if (/search/i.test(`${update.name || ""} ${update.kind || ""}`)) searches += 1;
    }
  });
  void closed.then((code) => {
    flush();
    const said = stderr.trim().split(/\r?\n/).slice(-3).join(" ");
    for (const reply of waiting.values()) reply.reject(new Error(said || `agy จบด้วยรหัส ${code} โดยไม่มีข้อความ`));
    waiting.clear();
  });

  let error = "";
  let usage = {};
  let model = wanted || "antigravity";
  const slow = setTimeout(() => { stopped ||= "Antigravity ไม่ตอบสนอง (ค้างตอนเริ่ม): ลองใหม่ หรืออัปเดต Antigravity"; child.kill(); }, START_MS);
  try {
    await ask("initialize", { protocolVersion: 1, clientInfo: { name: "homeday-ai-worker", version: "1" }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    const session = await ask("session/new", { cwd: dir, mcpServers: [] });
    if (wanted) await ask("session/set_model", { sessionId: session.sessionId, modelId: wanted });
    else model = session.models?.currentModelId || model;
    clearTimeout(slow);
    const result = await ask("session/prompt", { sessionId: session.sessionId, prompt });
    usage = result.usage || {};
    if (!["end_turn", "max_tokens"].includes(result.stopReason)) error = `Antigravity หยุดก่อนตอบเสร็จ (${result.stopReason || "ไม่บอกเหตุผล"})`;
    else if (!text.trim()) error = "Antigravity ไม่ได้ตอบอะไร";
  } catch (failure) {
    error = failure.message;
  } finally {
    clearTimeout(slow);
  }
  child.kill();
  await closed;
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
  error = stopped || error;
  const output = error ? "" : text.trim();
  // the CLI does not say which pages its search returned: the ones the answer cites are opened to check
  const sources = web && output ? await verifyUrls(urlsIn(output)) : [];
  return { output, error, detail: stderr, usage, model, sources, searches, images: [] };
}
