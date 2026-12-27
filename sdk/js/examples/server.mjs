// A whole app in one file (no dependencies): node server.mjs, then in Homeday AI Worker "เพิ่มระบบ" type
// localhost:3000 and allow. The page at http://localhost:3000 sends a prompt to your computer.
// Everyone here is the user "demo": put your own login where `currentUser` is.
import { createServer } from "node:http";
import { AiWorker, MemoryStore } from "../index.mjs";

const PORT = Number(process.env.PORT) || 3000;
const BASE = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
const ai = new AiWorker({ name: "Example App", linkUrl: `${BASE}/ai-worker/link`, secret: process.env.AI_WORKER_SECRET, store: new MemoryStore(), lang: "th" });
const currentUser = (_req) => ({ id: "demo", email: "demo@example.com" });

const json = (res, status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
const readJson = async (req) => { let raw = ""; for await (const c of req) raw += c; return JSON.parse(raw || "{}"); };

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, BASE);
  const user = currentUser(req);
  if (pathname === "/api/ai-worker") return ai.node()(req, res);
  if (pathname === "/ai-worker/link") return ai.nodeLinkPage(req, res, { user: user?.id, userLabel: user?.email });
  if (pathname === "/key" && req.method === "POST") return json(res, 200, { key: await ai.createKey(user.id, { endpoint: `${BASE}/api/ai-worker`, userLabel: user.email }) });
  if (pathname === "/computers") return json(res, 200, await ai.computers(user.id));
  if (pathname === "/ask" && req.method === "POST") {
    const { prompt, engine, image } = await readJson(req);
    try {
      const result = await ai.run({ user: user.id, prompt, kind: image ? "image" : "text", engine: engine || undefined }, { wait: 20_000 });
      return json(res, 200, result);
    } catch (error) {
      // error.code "no_worker": no computer is on, use your API here instead
      return json(res, 200, { error: error.message, code: error.code });
    }
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta charset="utf-8"><title>Example App</title><body style="font:15px system-ui;max-width:640px;margin:40px auto">
<h2>Example App</h2><p>เชื่อมเครื่อง: เปิด Homeday AI Worker › เพิ่มระบบ › พิมพ์ <code>${BASE.replace(/^https?:\/\//, "")}</code></p>
<textarea id="p" rows="4" style="width:100%">เขียนกลอนสั้นๆ เรื่องแมว</textarea>
<p><select id="e"><option value="">ตามที่เครื่องตั้งไว้</option><option>claude</option><option>codex</option><option>antigravity</option><option>gemini</option><option>copilot</option><option>ollama</option></select>
<label><input type="checkbox" id="i"> สร้างรูป (codex)</label> <button id="b">ส่ง</button></p><pre id="o" style="white-space:pre-wrap"></pre><div id="g"></div>
<script>b.onclick=async()=>{o.textContent="กำลังทำ…";g.innerHTML="";const r=await(await fetch("/ask",{method:"POST",body:JSON.stringify({prompt:p.value,engine:e.value,image:i.checked})})).json();
o.textContent=r.error?"ไม่สำเร็จ: "+r.error:r.output+"\\n\\n("+r.engine+" "+r.model+")";for(const im of r.images||[]){const x=new Image();x.src="data:"+im.source.media_type+";base64,"+im.source.data;x.style.maxWidth="100%";g.append(x)}}</script>`);
}).listen(PORT, () => console.log(`Example App: ${BASE}`));
