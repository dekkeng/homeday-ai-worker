#!/usr/bin/env node
// Stands in for Codex CLI in tests: --version, login status, and exec --json like the real one.
import { writeFileSync, readdirSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("codex-cli 0.99.0"); process.exit(0); }
if (args[0] === "login") { console.log("Logged in using ChatGPT"); process.exit(0); }
let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const out = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);
  const last = args[args.indexOf("--output-last-message") + 1];
  const image = args.find((a) => a.startsWith("--image="));
  const images = image ? image.slice(8).split(",") : [];
  const web = args.includes("tools.web_search=true");
  const model = args.includes("--model") ? args[args.indexOf("--model") + 1] : "default";
  out({ type: "thread.started", thread_id: "t" });
  if (web) out({ type: "item.completed", item: { type: "web_search", query: "ที่ดิน" } });
  const cite = process.env.FAKE_CITE || "";
  const text = `model=${model} images=${images.length} web=${web} instructions=${stdin.includes("<instructions>")} pdf-note=${stdin.includes("ข้าม")} ${cite}`;
  out({ type: "item.completed", item: { type: "agent_message", text } });
  out({ type: "turn.completed", usage: { input_tokens: 3, output_tokens: 4 } });
  writeFileSync(last, text);
});
