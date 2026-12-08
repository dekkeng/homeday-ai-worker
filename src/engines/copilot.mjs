import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WORK } from "../paths.mjs";
import { urlsIn, verifyUrls } from "../sources.mjs";
import { cachedList, findBin, npmGlobalFile, onLines, run, runSync, wantsWeb } from "./common.mjs";

/**
 * GitHub Copilot CLI (`copilot -p`) under the Copilot plan of the GitHub account it is signed in with (Free / Pro /
 * Business). It runs in an empty folder of its own with the shell and file writing denied, no MCP servers and no
 * custom instructions; non-interactive mode refuses anything else that needs permission, and pages on the web only
 * when the job asks for them. Pictures and PDFs go in as attachments.
 */
export const ID = "copilot";
export const LABEL = "GitHub Copilot CLI";
export const PLAN = "แพ็กเกจ GitHub Copilot";
export const PACKAGE = "@github/copilot";
export const CAN = ["web", "input"];
export const LOGIN = ["login"];

export function find() {
  const bin = findBin(
    [process.env.COPILOT_BIN, npmGlobalFile("@github", "copilot", "npm-loader.js"), "/usr/local/bin/copilot", "/opt/homebrew/bin/copilot"],
    "copilot",
    (modules) => join(modules, "@github", "copilot", "npm-loader.js"),
  );
  // VS Code's "copilot" only offers to install the CLI: not it
  return /copilot-shim/i.test(bin) ? "" : bin;
}

const env = () => ({ ...process.env, NO_COLOR: "1", COPILOT_AUTO_UPDATE: "false" });

/** Copilot keeps its sign-in in the system credential store; the account it signed in shows in ~/.copilot/config.json. */
function account() {
  if (process.env.COPILOT_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return { known: true, who: "token" };
  try {
    const raw = readFileSync(join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "config.json"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    const data = JSON.parse(raw);
    const users = data.logged_in_users || data.loggedInUsers || [];
    const last = data.last_logged_in_user || data.lastLoggedInUser || users[0];
    if (last) return { known: true, who: String(last.login || last.user || "") };
    return { known: false, who: "" };
  } catch {
    return { known: false, who: "" };
  }
}

export function status(bin) {
  const version = runSync(bin, ["--version"], { env: env() });
  const who = account();
  return {
    version: ((version.stdout || "").match(/\d+\.\d+\.\d+(?:-[\w.]+)?/) || ["?"])[0],
    // the credential store cannot be read from here: null = not known (usable; a job says so if it is not signed in)
    loggedIn: who.known ? true : null,
    plan: who.known ? "Copilot" : "",
    account: who.who === "token" ? "" : who.who,
    method: who.who === "token" ? "token" : "",
    warning: who.known ? "" : "ตรวจการล็อกอินจากภายนอกไม่ได้: ถ้ายังไม่ได้ล็อกอิน กด “ล็อกอิน”",
    login: "copilot login",
  };
}

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf" };
const MAX_ARG = 24_000;

/** Runs one job (see claude.mjs for ctx and what it resolves). */
/** The models Copilot CLI offers: the values `copilot help config` lists under `model`, read once per version. */
export function suggestModels(bin, status) {
  return cachedList(`copilot ${bin} ${status?.version || ""}`, () => {
    const lines = String(runSync(bin, ["help", "config"], { env: env(), timeout: 20_000 }).stdout || "").split(/\r?\n/);
    const at = lines.findIndex((line) => /^\s*`model`:/.test(line));
    const names = [];
    if (at >= 0) for (const line of lines.slice(at + 1)) { const m = line.match(/^\s+- "([^"]+)"/); if (!m) break; names.push(m[1]); }
    return names;
  });
}

export function runJob(bin, job, ctx) {
  return new Promise((resolve) => {
    const dir = join(WORK, `copilot-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    const web = wantsWeb(job);
    const attachments = [];
    const parts = [];
    if (job.system) parts.push(`<instructions>\n${job.system}\n</instructions>`);
    if (job.prompt) parts.push(job.prompt);
    for (const block of ctx.input || []) {
      if (block.type === "text") parts.push(block.text);
      else if (EXT[block.source?.media_type]) {
        const file = join(dir, `file-${attachments.length + 1}.${EXT[block.source.media_type]}`);
        writeFileSync(file, Buffer.from(block.source.data, "base64"));
        attachments.push(file);
      }
    }
    let prompt = parts.join("\n\n");
    // a command line has a length limit (Windows: 32k): a long task goes in as a file attachment
    if (prompt.length > MAX_ARG) {
      const file = join(dir, "task.md");
      writeFileSync(file, prompt);
      attachments.unshift(file);
      prompt = "งานทั้งหมดอยู่ในไฟล์แนบ task.md: ทำตามนั้น";
    }
    const model = job.model && job.model !== "default" ? job.model : "";
    const args = ["-p", prompt, "-s", "--no-color", "--stream", "on", "--no-custom-instructions", "--disable-builtin-mcps", "--no-ask-user",
      "--no-auto-update", "--disallow-temp-dir", "--deny-tool", "shell", "--deny-tool", "write", "-C", dir];
    if (web) args.push("--allow-all-urls");
    if (model) args.push("--model", model);
    for (const file of attachments) args.push("--attachment", file);
    const child = run(bin, args, { cwd: dir, env: env() });
    let stopped = "";
    ctx.register((reason) => { stopped = reason; child.kill(); });
    let text = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { text += chunk.toString("utf8"); ctx.onText(text); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
    child.stdin.on("error", () => undefined);
    child.stdin.end();
    child.on("error", (error) => { stderr += `\n${error.message}`; });
    child.on("close", async (code) => {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      const output = text.trim();
      const said = stderr.trim().split(/\r?\n/).slice(-3).join(" ");
      const error = stopped || (code !== 0 ? said || `copilot จบด้วยรหัส ${code}` : "") || (!output ? said || "copilot ไม่ได้ตอบอะไร" : "");
      const sources = new Set();
      if (!error && web) for (const url of await verifyUrls(urlsIn(output))) sources.add(url);
      resolve({ output: error ? "" : output, error, detail: stderr, usage: {}, model: model || "copilot", sources: [...sources], searches: 0, images: [] });
    });
  });
}
