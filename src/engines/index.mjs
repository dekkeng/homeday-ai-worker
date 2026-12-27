import * as antigravity from "./antigravity.mjs";
import * as claude from "./claude.mjs";
import * as codex from "./codex.mjs";
import * as copilot from "./copilot.mjs";
import * as gemini from "./gemini.mjs";
import * as ollama from "./ollama.mjs";

/**
 * The engines a job can name ("engine" in PROTOCOL.md); a job without one runs on Claude Code. Each module gives:
 * ID, LABEL, PLAN (what pays for it), PACKAGE (npm, "" if not from npm), CAN (what its jobs may ask for: "web",
 * "input" = pictures/PDFs in, "image" = pictures out), LOGIN (args of its sign-in command, null if none), find(),
 * status(bin), runJob(bin, job, ctx) and optionally suggestModels(bin, status) (the model names it offers, for the
 * settings; read here only for the engines switched on). One that is not on npm gives DOWNLOAD (its page) and, when it
 * has them, INSTALL ([file, args] of its own installer) and SELF_UPDATE (args of its update command).
 */
export const ENGINES = { claude, codex, antigravity, gemini, copilot, ollama };

/**
 * Which engines this computer has: found, signed in (status.loggedIn true, or null when it cannot be told from
 * outside), and switched on in the settings (config.engines; every engine when the setting was never made).
 */
export function detect(enabled = null) {
  const found = {};
  for (const [id, engine] of Object.entries(ENGINES)) {
    const on = !enabled || enabled.includes(id);
    const base = { id, label: engine.LABEL, plan: engine.PLAN, can: engine.CAN, package: engine.PACKAGE, on };
    const bin = engine.find();
    if (!bin) { found[id] = { ...base, bin: "", ready: false, status: null }; continue; }
    let status = null;
    try { status = engine.status(bin); } catch (error) { status = { version: "?", loggedIn: false, plan: "", method: "", warning: error.message, login: "" }; }
    let choices = [];
    if (on && engine.suggestModels) try { choices = engine.suggestModels(bin, status) || []; } catch { choices = []; }
    found[id] = { ...base, bin, choices, signedIn: status?.loggedIn !== false && status?.loggedIn !== undefined, ready: on && (status?.loggedIn === true || status?.loggedIn === null), status };
  }
  return found;
}
