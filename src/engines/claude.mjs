import { rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { WORK } from "../paths.mjs";
import { findBin, onLines, run, runSync, wantsWeb, withoutKeys } from "./common.mjs";

/**
 * Claude Code (`claude -p`) under the Claude plan it is signed in with (Pro / Max). Only WebSearch and WebFetch can
 * ever be turned on, so Claude cannot read this computer's files or run commands. Pictures and PDFs go in as
 * content blocks on stdin (stream-json), never written to disk.
 */
export const ID = "claude";
export const LABEL = "Claude Code";
export const PLAN = "แพ็กเกจ Claude Pro / Max";
export const PACKAGE = "@anthropic-ai/claude-code";
export const CAN = ["web", "input"];
export const LOGIN = ["auth", "login", "--claudeai"];
/** Claude Code installed by its own installer (not npm) updates itself this way. */
export const SELF_UPDATE = ["update"];
/** Model names to suggest in the settings (any full model id works too); a job without one runs on sonnet. */
export const suggestModels = () => ["sonnet", "opus", "haiku"];

export function find() {
  return findBin(
    [
      process.env.CLAUDE_BIN,
      process.env.APPDATA && join(process.env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
      join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"),
      "/usr/local/bin/claude",
      "/opt/homebrew/bin/claude",
    ],
    "claude",
    (modules) => join(modules, "@anthropic-ai", "claude-code", "bin", "claude.exe"),
  );
}

const env = () => ({
  ...withoutKeys(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]),
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS || "32000",
  DISABLE_AUTOUPDATER: "1",
});

export function status(bin) {
  const version = runSync(bin, ["--version"], { env: env() });
  const auth = runSync(bin, ["auth", "status"], { env: env() });
  let s = {};
  try { s = JSON.parse(auth.stdout || "{}"); } catch { /* older versions print text */ }
  const method = String(s.authMethod || "");
  return {
    version: (version.stdout || "").trim().split(/\s/)[0] || "?",
    loggedIn: Boolean(s.loggedIn),
    plan: String(s.subscriptionType || ""),
    account: String(s.email || s.account?.email || s.orgName || ""),
    method,
    warning: /api.?key|console/i.test(method) ? `Claude Code ล็อกอินแบบ ${method} ซึ่งเสียค่า API: ใช้ claude auth logout แล้วล็อกอินด้วยบัญชี Claude แทน` : "",
    login: "claude auth login --claudeai",
  };
}

/** Every address a web tool handed Claude: search results, pages it fetched, and links in what those pages said. */
function toolSources(result, into) {
  if (!result || typeof result !== "object") return;
  for (const hit of Array.isArray(result.results) ? result.results : []) {
    for (const link of Array.isArray(hit?.content) ? hit.content : []) if (typeof link?.url === "string") into.add(link.url);
  }
  if (typeof result.url === "string") into.add(result.url);
  if (typeof result.result === "string") for (const url of result.result.match(/https?:\/\/[^\s"'<>)\]}]+/g) || []) into.add(url.replace(/[.,;:]+$/, ""));
}

/**
 * Runs one job. ctx: { input (content blocks or null), onText(text so far), register(kill) }.
 * Resolves { output, error, usage, model, sources, searches }; never rejects.
 */
export function runJob(bin, job, ctx) {
  return new Promise((resolve) => {
    const model = job.model || "sonnet";
    const tools = wantsWeb(job) ? ["WebSearch", "WebFetch"] : [];
    const turns = Math.max(0, Math.min(40, Math.floor(Number(job.maxTurns) || 0)));
    const systemFile = join(tmpdir(), `homeday-ai-system-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
    writeFileSync(systemFile, job.system || "");
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--model", model, "--system-prompt-file", systemFile,
      "--tools", tools.join(","), "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--setting-sources", ""];
    if (tools.length) args.push("--allowedTools", tools.join(","));
    if (turns) args.push("--max-turns", String(turns));
    if (ctx.input) args.push("--input-format", "stream-json");
    const child = run(bin, args, { cwd: WORK, env: env() });
    let stopped = "";
    ctx.register((reason) => { stopped = reason; child.kill(); });
    let text = "";
    let final = null;
    let usedModel = model;
    let stderr = "";
    let searches = 0;
    const sources = new Set();
    const flush = onLines(child.stdout, (line) => {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "system" && event.subtype === "init" && event.model) usedModel = event.model;
      if (event.type === "stream_event" && event.event?.type === "content_block_delta" && event.event.delta?.type === "text_delta") { text += event.event.delta.text || ""; ctx.onText(text); }
      if (event.type === "assistant") {
        for (const part of event.message?.content || []) if (part.type === "tool_use" && part.name === "WebSearch") searches += 1;
        if (!text) text = (event.message?.content || []).filter((part) => part.type === "text").map((part) => part.text).join("");
      }
      if (event.type === "user" && event.tool_use_result) toolSources(event.tool_use_result, sources);
      if (event.type === "result") final = event;
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
    child.stdin.on("error", () => undefined);
    if (ctx.input) {
      const content = [...(job.prompt ? [{ type: "text", text: job.prompt }] : []), ...ctx.input];
      child.stdin.end(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
    } else child.stdin.end(job.prompt || "");
    child.on("error", (error) => { stderr += `\n${error.message}`; });
    child.on("close", (code) => {
      flush();
      try { rmSync(systemFile); } catch { /* ignore */ }
      const output = (typeof final?.result === "string" && final.result.trim() ? final.result : text).trim();
      const error = stopped || (final?.is_error ? String(final.result || final.subtype || "Claude error") : "") || (!output ? stderr.trim() || `claude จบด้วยรหัส ${code} โดยไม่มีข้อความ` : "");
      resolve({
        output: error ? "" : output,
        error,
        detail: stderr,
        usage: { ...(final?.usage || {}), cost_usd_equivalent: final?.total_cost_usd, duration_ms: final?.duration_ms },
        model: usedModel,
        sources: [...sources],
        searches,
        images: [],
      });
    });
  });
}
