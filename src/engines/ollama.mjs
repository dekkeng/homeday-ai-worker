import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { findBin } from "./common.mjs";

/**
 * Ollama: models that run on this computer itself (free, nothing leaves the computer). Talks to the Ollama app's
 * local server (OLLAMA_HOST, default 127.0.0.1:11434). The model is the job's, or the first one pulled. Pictures go
 * to models that can see (e.g. gemma3, llava, qwen2.5vl); there is no web search.
 */
export const ID = "ollama";
export const LABEL = "Ollama (โมเดลในเครื่อง)";
export const PLAN = "ฟรี รันบนเครื่องนี้";
export const PACKAGE = "";
export const DOWNLOAD = "https://ollama.com/download";
export const CAN = ["input"];
export const LOGIN = null;
/** Model names to suggest in the settings: the ones pulled on this computer (a job without one gets the first). */
export const suggestModels = (_bin, status) => status?.models || [];

export const base = () => {
  const host = String(process.env.OLLAMA_HOST || "127.0.0.1:11434").replace(/\/+$/, "");
  return /^https?:\/\//.test(host) ? host : `http://${host.replace(/^0\.0\.0\.0/, "127.0.0.1")}`;
};

export function find() {
  return findBin(
    [
      process.env.OLLAMA_BIN,
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe"),
      "/Applications/Ollama.app/Contents/Resources/ollama",
      "/usr/local/bin/ollama",
      "/usr/bin/ollama",
      "/opt/homebrew/bin/ollama",
    ],
    "ollama",
    () => "",
  );
}

/** GET on the local server, synchronously (detect() is synchronous): through a short node child. */
function getSync(path) {
  const script = `fetch(${JSON.stringify(base() + path)},{signal:AbortSignal.timeout(3000)}).then(r=>r.text()).then(t=>process.stdout.write(t),()=>process.exit(1))`;
  const out = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 6000, windowsHide: true });
  if (out.status !== 0) return null;
  try { return JSON.parse(out.stdout); } catch { return null; }
}

export function status() {
  const version = getSync("/api/version");
  if (!version) return { version: "?", loggedIn: false, plan: "", account: "", method: "", warning: "เปิดแอป Ollama ก่อน (ยังไม่ได้เปิดอยู่)", login: "" };
  const models = (getSync("/api/tags")?.models || []).map((m) => m.name);
  return {
    version: String(version.version || "?"),
    loggedIn: models.length > 0,
    plan: models.length ? `${models.length} โมเดล` : "",
    account: models.slice(0, 3).join(", "),
    method: "",
    warning: models.length ? "" : "ยังไม่มีโมเดล: รัน ollama pull gemma3 (หรือโมเดลอื่น) แล้วกดตรวจใหม่",
    login: "",
    models,
  };
}

/** Runs one job (see claude.mjs for ctx and what it resolves). */
export async function runJob(_bin, job, ctx) {
  const started = Date.now();
  const fail = (error) => ({ output: "", error, detail: "", usage: {}, model: job.model || "ollama", sources: [], searches: 0, images: [] });
  if ((Array.isArray(job.tools) ? job.tools : []).some((t) => ["web", "WebSearch", "WebFetch"].includes(t))) return fail("Ollama ค้นเว็บไม่ได้: ใช้ AI ตัวอื่นกับงานที่ต้องค้นเว็บ");
  const controller = new AbortController();
  let stopped = "";
  ctx.register((reason) => { stopped = reason; controller.abort(); });
  try {
    const models = ((await (await fetch(`${base()}/api/tags`, { signal: AbortSignal.timeout(5000) })).json()).models || []).map((m) => m.name);
    const wanted = job.model && !["default", "any"].includes(job.model) ? job.model : "";
    const model = wanted ? models.find((m) => m === wanted || m === `${wanted}:latest`) : models[0];
    if (!model) return fail(wanted ? `ไม่มีโมเดล ${wanted} ในเครื่องนี้ (ollama pull ${wanted})` : "ยังไม่มีโมเดลในเครื่อง (ollama pull gemma3)");
    const text = [job.prompt || "", ...(ctx.input || []).filter((b) => b.type === "text").map((b) => b.text)].filter(Boolean).join("\n\n");
    const images = (ctx.input || []).filter((b) => b.type === "image" && b.source?.data).map((b) => b.source.data);
    const messages = [...(job.system ? [{ role: "system", content: job.system }] : []), { role: "user", content: text, ...(images.length ? { images } : {}) }];
    const res = await fetch(`${base()}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, messages, stream: true }), signal: controller.signal });
    if (!res.ok) return fail(`Ollama: ${(await res.text()).slice(0, 300)}`);
    let output = "";
    let last = {};
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.error) return fail(`Ollama: ${event.error}`);
        if (event.message?.content) { output += event.message.content; ctx.onText(output); }
        if (event.done) last = event;
      }
    }
    output = output.trim();
    if (!output) return fail("Ollama ไม่ได้ตอบอะไร");
    return { output, error: "", detail: "", usage: { input_tokens: last.prompt_eval_count, output_tokens: last.eval_count, duration_ms: Date.now() - started }, model, sources: [], searches: 0, images: [] };
  } catch (error) {
    return fail(stopped || (error?.cause?.code === "ECONNREFUSED" ? "เปิดแอป Ollama ก่อน" : error?.message || String(error)));
  }
}
