import * as claude from "./claude.mjs";
import * as codex from "./codex.mjs";

/** The engines a job can name ("engine" in PROTOCOL.md); a job without one runs on Claude Code. */
export const ENGINES = { claude, codex };

/** Which engines this computer can run now: found and signed in. */
export function detect() {
  const found = {};
  for (const [id, engine] of Object.entries(ENGINES)) {
    const bin = engine.find();
    if (!bin) { found[id] = { id, label: engine.LABEL, bin: "", ready: false, status: null }; continue; }
    let status = null;
    try { status = engine.status(bin); } catch (error) { status = { version: "?", loggedIn: false, plan: "", method: "", warning: error.message, login: "" }; }
    found[id] = { id, label: engine.LABEL, bin, ready: Boolean(status?.loggedIn), status };
  }
  return found;
}
