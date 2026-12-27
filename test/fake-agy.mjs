#!/usr/bin/env node
// Stands in for Google's Antigravity CLI in tests: --version, login --status, models, update, and `acp` (JSON-RPC, one
// message a line) like the real one (1.6.4). FAKE_AGY=signed-out | api-key | hang changes how it behaves.
import { readFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const how = process.env.FAKE_AGY || "";
if (args[0] === "--version") { console.log("1.6.4"); process.exit(0); }
if (args[0] === "login") {
  if (how === "signed-out") { console.log("Not signed in."); process.exit(1); }
  console.log(how === "api-key" ? "Using a Gemini API key." : "Signed in as someone@example.com (Google OAuth).");
  process.exit(0);
}
if (args[0] === "models") { console.log("Fetching available models...\ngemini-test-high\tGemini Test (High)\ngemini-test-low\tGemini Test (Low)"); process.exit(0); }
if (args[0] === "update") { console.log("updated"); process.exit(0); }
if (args[0] !== "acp") { console.error(`unexpected ${args[0]}`); process.exit(2); }

const agent = readFileSync(join(process.cwd(), ".agents", "agents", `${args[args.indexOf("--agent") + 1]}.md`), "utf8");
const tools = agent.match(/^tools: \[(.*)\]$/m)[1];
const ownData = args[args.indexOf("--gemini-dir") + 1].startsWith(process.cwd());
const out = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (u) => out({ method: "session/update", params: { sessionId: "s", update: u } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
let model = "gemini-test-high";
let asked = null;
let refusal = "";

function answer(id, prompt) {
  const text = prompt.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  if (text.includes("LIMIT")) return out({ id, error: { code: -32603, message: "Internal error", data: "usage limit reached, try again in 2 hours" } });
  if (text.includes("DIE")) { console.error("agy: something broke"); process.exit(3); }
  if (text.includes("SLOW")) return undefined;
  if (text.includes("REFUSE")) return out({ id, result: { stopReason: "refusal" } });
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking, not part of the answer" } });
  if (tools.includes("search_web")) {
    say("ขอค้นก่อน");
    update({ sessionUpdate: "tool_call", toolCallId: "1", name: "search_web", kind: "search", status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "1", name: "search_web", kind: "search", status: "completed" });
  }
  const kinds = prompt.filter((p) => p.type !== "text").map((p) => (p.type === "image" ? p.mimeType : p.resource.mimeType)).join("+");
  // one Thai message cut in the middle of a letter, as a pipe may do
  const line = Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "สวัสดี " } } } })}\n`);
  const cut = line.indexOf(Buffer.from("ส")) + 1;
  process.stdout.write(line.subarray(0, cut));
  setTimeout(() => {
    process.stdout.write(line.subarray(cut));
    say(`tools=[${tools}] own=${ownData} system=${text.includes("<instructions>")} files=${kinds} permission=${refusal} key=${Boolean(process.env.GEMINI_API_KEY)}`);
    out({ id, result: { stopReason: "end_turn", usage: { totalTokens: 9 } } });
  }, 60);
  return undefined;
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const m = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (how === "hang") continue;
    if (m.method === "initialize") out({ id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") out({ id: m.id, result: { sessionId: "s", models: { currentModelId: model } } });
    else if (m.method === "session/set_model") {
      if (m.params.modelId.startsWith("gemini-test")) { model = m.params.modelId; out({ id: m.id, result: {} }); }
      else out({ id: m.id, error: { code: -32602, message: `Unknown model ID: ${m.params.modelId}` } });
    } else if (m.method === "session/prompt") {
      asked = m;
      out({ id: 900, method: "session/request_permission", params: { sessionId: "s", options: [{ optionId: "allow", kind: "allow_once" }] } });
    } else if (m.id === 900) { refusal = m.result.outcome.outcome; answer(asked.id, asked.params.prompt); }
  }
});
process.stdin.on("end", () => process.exit(0));
