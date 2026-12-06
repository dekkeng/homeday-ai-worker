#!/usr/bin/env node
// Stands in for Claude Code in tests: answers --version and auth status, and for -p prints stream-json like the real one.
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })); process.exit(0); }
let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const out = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);
  const model = args[args.indexOf("--model") + 1];
  const tools = args[args.indexOf("--tools") + 1];
  const streamIn = args.includes("--input-format");
  const message = streamIn ? JSON.parse(stdin.trim()).message : null;
  const blocks = message ? message.content.map((b) => b.type).join(",") : "text";
  out({ type: "system", subtype: "init", model: `claude-${model}-test` });
  if (tools.includes("WebSearch")) {
    out({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "x" } }] } });
    out({ type: "user", message: { content: [] }, tool_use_result: { query: "x", results: [{ content: [{ title: "a", url: "https://seen.example/1" }] }] } });
  }
  if (stdin.includes("LIMIT")) { out({ type: "result", is_error: true, result: "You've hit your usage limit · resets 3pm" }); return; }
  const text = `tools=${tools} blocks=${blocks}`;
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  out({ type: "result", is_error: false, result: text, usage: { output_tokens: 5 } });
});
