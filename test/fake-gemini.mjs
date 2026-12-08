#!/usr/bin/env node
// Stands in for Gemini CLI in tests: --version, and -p --output-format stream-json like the real one (0.72).
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("0.72.1"); process.exit(0); }
if (args[0] === "models") { console.log("Loaded cached credentials."); console.log(JSON.stringify([{ id: "auto" }, { modelId: "gemini-test-pro" }, { id: "bad name" }])); process.exit(0); }
let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const out = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);
  const policy = readFileSync(args[args.indexOf("--policy") + 1], "utf8");
  const files = (stdin.match(/@file-\d+\.\w+/g) || []).length;
  out({ type: "init", session_id: "s", model: args.includes("--model") ? args[args.indexOf("--model") + 1] : "gemini-test" });
  out({ type: "message", role: "user", content: stdin });
  const web = !policy.includes('"google_web_search"');
  if (web) out({ type: "tool_use", tool_name: "google_web_search", tool_id: "1", parameters: { query: "x" } }), out({ type: "tool_result", tool_id: "1", status: "success", output: "found https://seen.example/g" });
  out({ type: "message", role: "assistant", content: `shell-denied=${policy.includes('"run_shell_command"')} `, delta: true });
  out({ type: "message", role: "assistant", content: `web=${web} files=${files}`, delta: true });
  out({ type: "result", status: "success", stats: { total_tokens: 9 } });
});
