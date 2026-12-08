#!/usr/bin/env node
// Stands in for GitHub Copilot CLI in tests: --version, and -p … -s (plain text answer) like the real one (1.0).
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("GitHub Copilot CLI 1.0.122."); process.exit(0); }
if (args[0] === "help" && args[1] === "config") {
  for (const line of ["Configuration Settings:", "  `mouse`: mouse support", "    - \"on\"", "  `model`: AI model to use for Copilot CLI.", "    - \"claude-sonnet-test\"", "    - \"gpt-test\"", "  `theme`: colors", "    - \"dark\""]) console.log(line);
  process.exit(0);
}
const prompt = args[args.indexOf("-p") + 1];
if (prompt.includes("FAIL")) { process.stderr.write("Error: not logged in\n"); process.exit(1); }
const attachments = args.filter((a, i) => args[i - 1] === "--attachment").length;
const denied = args.join(" ").includes("--deny-tool shell --deny-tool write");
process.stdout.write(`denied=${denied} urls=${args.includes("--allow-all-urls")} attachments=${attachments} `);
process.stdout.write(`long=${prompt.includes("task.md")}`);
