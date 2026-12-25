/* The status page (served by ui.mjs). One file, no build: it asks /api/state every 2 seconds and draws it. */
export const PAGE = `<!doctype html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Homeday AI Worker</title>
<style>
:root{--ink:#1c1b19;--muted:#6b675f;--line:#e7e3da;--paper:#f6f5f2;--card:#fff;--green:#15803d;--amber:#b45309;--red:#b91c1c;--blue:#1d4ed8;--brand:#1f3a5f}
*{box-sizing:border-box}body{margin:0;font:14px/1.55 system-ui,"Segoe UI","Noto Sans Thai",sans-serif;background:var(--paper);color:var(--ink)}
header{display:flex;align-items:center;gap:14px;padding:18px 24px;background:var(--brand);color:#fff}
header h1{font-size:18px;margin:0;font-weight:650}header .sub{opacity:.75;font-size:12.5px}
.dot{width:12px;height:12px;border-radius:50%;display:inline-block;flex:none}
main{max-width:980px;margin:0 auto;padding:20px 18px 60px;display:grid;gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
.card h2{font-size:15px;margin:0 0 12px;display:flex;align-items:center;gap:8px}
.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.grow{flex:1;min-width:0}
.item{display:flex;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--line)}.item:first-of-type{border-top:0}
.poll{margin-top:4px}.poll select{padding:3px 6px;font-size:12px}button.link{background:none;border:none;color:#2563eb;padding:0 2px;cursor:pointer;font-size:12px;text-decoration:underline}
#defaults{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}#defaults select{padding:6px 8px;font-size:12.5px;max-width:320px}
.name{font-weight:600}.muted{color:var(--muted)}.small{font-size:12.5px}.tiny{font-size:11.5px}
.badge{display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:2px 9px;border-radius:99px;background:#f1efe9;color:var(--muted);white-space:nowrap}
.badge.green{background:#dcfce7;color:var(--green)}.badge.amber{background:#fef3c7;color:var(--amber)}.badge.red{background:#fee2e2;color:var(--red)}.badge.blue{background:#dbeafe;color:var(--blue)}
button{font:inherit;font-size:13px;border:1px solid var(--line);background:#fff;border-radius:9px;padding:6px 12px;cursor:pointer;color:var(--ink)}
button:hover{background:#faf9f6}button.primary{background:var(--brand);border-color:var(--brand);color:#fff}button.primary:hover{opacity:.92}
button.danger{color:var(--red)}button.x{border:0;background:transparent;color:var(--muted);padding:2px 6px;font-size:14px;line-height:1}button.x:hover{color:var(--red);background:#fee2e2}button:disabled{opacity:.5;cursor:default}
input[type=text],select{font:inherit;font-size:13px;border:1px solid var(--line);border-radius:9px;padding:7px 10px;background:#fff}
.switch{position:relative;width:38px;height:22px;flex:none}.switch input{opacity:0;width:0;height:0}
.switch span{position:absolute;inset:0;background:#d6d3cc;border-radius:99px;transition:.15s;cursor:pointer}
.switch span:before{content:"";position:absolute;width:16px;height:16px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.15s}
.switch input:checked+span{background:var(--green)}.switch input:checked+span:before{transform:translateX(16px)}
.notice{padding:10px 14px;border-radius:10px;background:#dcfce7;color:var(--green)}.notice.bad{background:#fee2e2;color:var(--red)}
table{width:100%;border-collapse:collapse;font-size:12.5px}td,th{text-align:left;padding:6px 8px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border-top:0}
pre{margin:0;max-height:300px;overflow:auto;background:#1c1b19;color:#e7e3da;border-radius:10px;padding:12px;font-size:11.5px;line-height:1.5;white-space:pre-wrap}
.big{font-size:16px;font-weight:650}
</style></head><body>
<header><span class="dot" id="hdot"></span><div class="grow"><h1>Homeday AI Worker</h1><div class="sub" id="hsub">กำลังโหลด…</div></div><div id="hact"></div></header>
<main>
<div id="notice"></div>
<section class="card"><h2>สถานะ</h2><div id="status"></div></section>
<section class="card"><h2>AI บนเครื่องนี้ <span class="muted small">เปิดสวิตช์ตัวที่จะใช้ แล้วติดตั้งและล็อกอินบัญชีของเครื่องนี้ (แต่ละเครื่องใช้คนละบัญชีได้)</span></h2><div id="engines"></div>
<div id="defaults"></div>
<div class="row" style="margin-top:10px"><button data-do="redetect">ตรวจใหม่</button><button data-do="check-engines">ตรวจเวอร์ชันใหม่</button></div></section>
<section class="card"><h2>ระบบที่รับงาน</h2><div id="apps"></div>
<div class="row" style="margin-top:12px"><input type="text" id="addv" class="grow" placeholder="เพิ่มระบบ: ที่อยู่ เช่น app.example.com หรือวางคีย์ hdw1.…"><button class="primary" id="addb">เพิ่ม</button></div>
<div class="tiny muted" style="margin-top:6px">ใส่ที่อยู่แล้วเบราว์เซอร์จะเปิดหน้าอนุญาตของระบบนั้น (ล็อกอินด้วยบัญชีของคุณ) งานของบัญชีไหนจะมาที่เครื่องที่บัญชีนั้นอนุญาตไว้</div></section>
<section class="card"><h2>ตั้งค่า</h2><div id="settings"></div></section>
<section class="card"><h2><span class="grow">งาน <span class="muted small">เก็บประวัติ 7 วัน (ล้างงานที่เก่ากว่าวันละครั้ง)</span></span><span id="jobsact"></span></h2><div id="jobs"></div></section>
<section class="card"><h2>บันทึกการทำงาน <span class="muted small">เก็บ 24 ชั่วโมงล่าสุด</span></h2><pre id="log"></pre></section>
</main>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ago = (t) => { if (!t) return "ยังไม่เคย"; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + " วิที่แล้ว" : s < 3600 ? Math.round(s / 60) + " นาทีที่แล้ว" : new Date(t).toLocaleString("th-TH"); };
const time = (t) => new Date(t).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });
let S = null, busy = false;
async function act(body) {
  busy = true; document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try { const r = await fetch("/api/action", { method: "POST", headers: { "Content-Type": "application/json", "X-Hdw-UI": "1" }, body: JSON.stringify(body) }); const d = await r.json(); S = d.state; }
  catch (e) { S = S && { ...S, notice: { text: "ติดต่อ worker ไม่ได้: " + e.message, ok: false } }; }
  busy = false; draw();
}
document.addEventListener("click", (e) => { const b = e.target.closest("[data-do]"); if (!b) return; const d = { ...b.dataset }; if (d.confirm && !confirm(d.confirm)) return; delete d.confirm; act(d); });
document.addEventListener("change", (e) => { const t = e.target; if (t.dataset.enable) act({ do: "enable", url: t.dataset.enable, value: t.checked }); if (t.dataset.engineOn) act({ do: "engine", engine: t.dataset.engineOn, value: t.checked }); if (t.dataset.poll) { t.blur(); act({ do: "poll", url: t.dataset.poll, value: t.value }); } if (t.dataset.default) { const [engine, ...rest] = t.value.split("|"); let model = rest.join("|"); if (model === "__other") { const typed = prompt("ชื่อโมเดลของ " + engine, ""); if (typed === null) { t.value = t.dataset.was; return; } model = typed.trim(); } t.blur(); act({ do: "default", kind: t.dataset.default, engine, model }); } if (t.id === "conc") act({ do: "concurrency", value: t.value }); if (t.id === "auto") act({ do: "autostart", value: t.checked }); if (t.id === "landsmaps") act({ do: "landsmaps", value: t.checked }); if (t.id === "autoup") act({ do: "autoupdate", value: t.checked }); if (t.id === "autoconn") act({ do: "autoconnect", value: t.checked }); });
const updateLine = (u) => u.status === "checking" ? "กำลังตรวจ…" : u.status === "waiting" ? "จะอัปเดตเป็น v" + esc(u.latest) + " เมื่องานที่ทำอยู่เสร็จ (ระหว่างนี้ไม่รับงานใหม่)"
  : u.status === "installing" ? "กำลังอัปเดตเป็น v" + esc(u.latest) + "…" : u.status === "restarting" ? "อัปเดตแล้ว กำลังเปิดใหม่…"
  : u.status === "available" ? "มีเวอร์ชันใหม่ v" + esc(u.latest) : u.status === "dev" ? "มี v" + esc(u.latest) + " (โฟลเดอร์นี้เป็น git checkout: ใช้ git pull)"
  : u.status === "error" ? '<span style="color:var(--red)">' + esc(u.message) + "</span>" : u.checkedAt ? "เป็นเวอร์ชันล่าสุด • ตรวจเมื่อ " + ago(u.checkedAt) : "ตรวจทุก 6 ชั่วโมง";
$("addb").onclick = () => { const v = $("addv").value.trim(); if (v) { act({ do: "add", value: v }); $("addv").value = ""; } };
$("addv").onkeydown = (e) => { if (e.key === "Enter") $("addb").click(); };
const appBadge = (a) => a.linking ? '<span class="badge blue">รอกดอนุญาตในเบราว์เซอร์…</span>'
  : a.status === "new" ? '<span class="badge">ยังไม่ได้เชื่อม</span>' : a.status === "off" ? '<span class="badge">ปิดไว้</span>'
  : a.status === "active" ? '<span class="badge green">● รับงานอยู่</span>' : a.status === "limited" ? '<span class="badge amber">โควตาหมด ถึง ' + time(a.limitedUntil) + '</span>'
  : a.status === "revoked" ? '<span class="badge red">คีย์ถูกยกเลิก</span>' : a.status === "error" ? '<span class="badge red">ติดต่อไม่ได้</span>' : '<span class="badge">กำลังเชื่อม…</span>';
function draw() {
  if (!S) return;
  const ready = S.engines.filter((e) => e.ready);
  const live = S.apps.filter((a) => a.status === "active");
  const color = S.paused ? "#f59e0b" : !ready.length ? "#9ca3af" : S.running.length ? "#3b82f6" : live.length ? "#22c55e" : S.apps.some((a) => a.status === "error" || a.status === "revoked") ? "#ef4444" : "#9ca3af";
  $("hdot").style.background = color;
  $("hsub").textContent = S.computer + " • v" + S.version + " • เปิดมา " + ago(S.startedAt).replace("ที่แล้ว", "");
  $("hact").innerHTML = S.paused ? '<button class="primary" data-do="resume">▶ เปิดรับงาน</button>' : '<button data-do="pause" style="background:transparent;color:#fff;border-color:#ffffff66">⏸ หยุดรับงานชั่วคราว</button>';
  $("notice").innerHTML = S.notice ? '<div class="notice ' + (S.notice.ok ? "" : "bad") + '">' + esc(S.notice.text) + "</div>" : "";
  $("status").innerHTML = '<div class="big">' + (S.paused ? "หยุดรับงานชั่วคราว: งานไปใช้ API" : !ready.length ? "ยังไม่มี AI ที่ล็อกอินไว้" : S.running.length ? "กำลังทำ " + S.running.length + " งาน" : live.length ? "พร้อมรับงานจาก " + live.map((a) => a.name).join(", ") : "ยังไม่ได้เชื่อมกับระบบไหน") + "</div>"
    + '<div class="muted small">' + (ready.length ? "ใช้ " + ready.map((e) => e.label + (e.account ? " (" + esc(e.account) + ")" : "")).join(" • ") : "เลือก ติดตั้ง และล็อกอิน AI ที่จะใช้ด้านล่าง") + "</div>";
  const caps = (e) => (e.can.includes("web") ? "ค้นเว็บ • " : "") + (e.can.includes("input") ? "อ่านรูป/PDF" : "") + (e.can.includes("image") ? " • สร้างรูป" : "");
  $("engines").innerHTML = S.engines.map((e) => '<div class="item">'
    + '<label class="switch" title="ใช้ AI ตัวนี้บนเครื่องนี้"><input type="checkbox" data-engine-on="' + e.id + '"' + (e.on ? " checked" : "") + "><span></span></label>"
    + '<div class="grow"><div class="name">' + esc(e.label) + ' <span class="muted small">' + esc(e.about) + "</span></div>"
    + '<div class="small muted">' + (e.busy ? (e.busy === "installing" ? "กำลังติดตั้ง…" : "กำลังอัปเดต…") : !e.installed ? "ยังไม่ได้ติดตั้ง" : "v" + esc(e.version) + (e.outdated ? ' <span style="color:var(--amber)">• มี v' + esc(e.latest) + "</span>" : "") + (e.plan ? " • " + esc(e.plan) : "") + (e.account ? " • " + esc(e.account) : "") + (e.signedIn === false ? " • ยังไม่ได้ล็อกอิน" : ""))
    + ' <span class="tiny">(' + caps(e) + ")</span></div>"
    + (e.warning && e.on ? '<div class="small" style="color:var(--red)">' + esc(e.warning) + "</div>" : "") + "</div>"
    + (!e.on ? '<span class="badge">ไม่ใช้</span>' : e.ready ? '<span class="badge green">พร้อม</span>' : '<span class="badge">ไม่พร้อม</span>')
    + (!e.installed ? '<button class="primary" data-do="install-engine" data-engine="' + e.id + '"' + (e.busy ? " disabled" : "") + ">ติดตั้ง</button>"
      : (e.login ? '<button ' + (e.signedIn === false && e.on ? 'class="primary"' : "") + ' data-do="login" data-engine="' + e.id + '">' + (e.signedIn === false ? "ล็อกอิน" : "เปลี่ยนบัญชี") + "</button>" : "")
        + '<button ' + (e.outdated ? 'class="primary"' : "") + ' data-do="update-engine" data-engine="' + e.id + '"' + (e.busy ? " disabled" : "") + ' title="อัปเดตเป็นเวอร์ชันล่าสุด">อัปเดต</button>')
    + "</div>").join("");
  const defaultBox = (kind) => {
    const now = S.defaults[kind], val = now.engine ? now.engine + "|" + now.model : "";
    const able = S.engines.filter((e) => e.on && e.installed && (kind === "text" || e.can.includes(kind)));
    if (!able.length && !now.engine) return '<select disabled><option>' + (kind === "text" ? "ยังไม่มี AI ที่พร้อม" : "ยังไม่มี AI ในเครื่องนี้ที่" + (kind === "image" ? "สร้างรูป" : "ทำวิดีโอ") + "ได้") + "</option></select>";
    let found = val === "", html = '<select data-default="' + kind + '" data-was="' + esc(val) + '"><option value="">อัตโนมัติ (AI ตัวแรกที่พร้อม)</option>';
    for (const e of able) {
      const list = now.engine === e.id && now.model && !e.choices.includes(now.model) ? [now.model, ...e.choices] : e.choices;
      html += '<optgroup label="' + esc(e.label + (e.ready ? "" : " (ยังไม่พร้อม)")) + '">' + ["", ...list].map((m) => { const v = e.id + "|" + m; if (v === val) found = true; return '<option value="' + esc(v) + '"' + (v === val ? " selected" : "") + ">" + esc(e.label.split(" (")[0] + " • " + (m || "โมเดลเริ่มต้น")) + "</option>"; }).join("")
        + '<option value="' + e.id + '|__other">' + esc(e.label.split(" (")[0]) + ' • พิมพ์ชื่อโมเดลเอง…</option></optgroup>';
    }
    if (!found) html += '<option value="' + esc(val) + '" selected>' + esc(now.engine + " • " + (now.model || "โมเดลเริ่มต้น")) + " (ปิดอยู่หรือไม่ได้ติดตั้ง)</option>";
    return html + "</select>";
  };
  if (!document.activeElement?.dataset?.default) $("defaults").innerHTML = '<div class="name">เมื่อแอปไม่ระบุ AI <span class="muted small">ตั้งรวมทั้งเครื่อง</span></div>'
    + '<div class="tiny muted">แอปบอกแค่ประเภทงาน ก็จะใช้ AI และโมเดลที่ตั้งไว้ตรงนี้ • ถ้าแอประบุ AI มาเอง จะใช้ตามแอป (พร้อมโมเดลที่แอปส่ง ไม่ส่ง = โมเดลเริ่มต้นของ AI ตัวนั้น) • AI ที่ตั้งไว้ทำงานนั้นไม่ได้ตอนนี้ จะใช้ AI ตัวแรกที่พร้อมแทน</div>'
    + [["text", "งานข้อความ", "ตอบ เขียน สรุป ค้นเว็บ อ่านรูป/PDF"], ["image", "งานรูป", "สร้างรูป"], ["video", "งานวิดีโอ", "สร้างวิดีโอ"]].map(([k, name, about]) => '<div class="item"><div class="grow"><div class="small"><b>' + name + '</b> <span class="muted tiny">' + about + "</span></div></div>" + defaultBox(k) + "</div>").join("");
  const every = (n) => n % 86400 === 0 ? (n === 86400 ? "วันละครั้ง" : n / 86400 + " วัน") : n % 3600 === 0 ? n / 3600 + " ชั่วโมง" : n % 60 === 0 ? n / 60 + " นาที" : n + " วิ";
  const pollBox = (a) => { const list = [10, 30, 60, 300, 900, 1800, 3600, 21600, 43200, 86400]; if (!list.includes(a.pollSeconds)) list.push(a.pollSeconds); list.sort((x, y) => x - y);
    return '<select data-poll="' + esc(a.url) + '" title="งานที่ระบบนี้ส่งมาจะเริ่มช้าสุดตามช่วงนี้ (ระหว่างทำงานของระบบนี้ จะติดต่อทุก 10 วิ)">' + list.map((n) => '<option value="' + n + '"' + (n === a.pollSeconds ? " selected" : "") + ">" + every(n) + (n === 10 ? " (ค่าเริ่มต้น)" : "") + "</option>").join("") + "</select>"; };
  const pollLine = (a) => !a.connected ? "" : '<div class="small muted poll">ถามหางานทุก ' + pollBox(a)
    + (a.pollSeconds >= 60 && a.nextPollAt && (a.status === "active" || a.status === "limited") ? " • ครั้งถัดไป " + time(a.nextPollAt) + ' <button class="link" data-do="poll-now" data-url="' + esc(a.url) + '">ถามตอนนี้</button>' : "") + "</div>";
  if (!document.activeElement?.dataset?.poll) $("apps").innerHTML = S.apps.length ? S.apps.map((a) => '<div class="item">'
    + '<label class="switch" title="' + (a.connected ? "เปิด/ปิดรับงานจากระบบนี้" : "เปิด = เชื่อมต่อเองตอนเปิด worker") + '"><input type="checkbox" data-enable="' + esc(a.url) + '"' + (a.enabled ? " checked" : "") + "><span></span></label>"
    + '<div class="grow"><div class="name">' + esc(a.name) + ' <span class="muted small">' + esc(a.host) + "</span></div>"
    + '<div class="small muted">' + (a.connected ? (a.running ? "กำลังทำ " + a.running + " งาน • " : "") + "ติดต่อล่าสุด " + ago(a.lastOkAt) : "กดเชื่อมต่อ แล้วอนุญาตในเบราว์เซอร์ด้วยบัญชีของคุณ") + (a.message && a.status !== "active" ? " • " + esc(a.message) : "") + "</div>" + pollLine(a) + "</div>"
    + appBadge(a)
    + (a.status === "limited" ? '<button class="primary" data-do="retry-limit" data-url="' + esc(a.url) + '" title="โควตารีเซ็ตก่อนกำหนด? กดเพื่อรับงานต่อทันที ถ้ายังไม่กลับมา งานแรกที่รับจะไม่สำเร็จ แล้วพักใหม่เอง">ลองใหม่ตอนนี้</button>' : "")
    + (!a.connected || a.status === "revoked" ? '<button class="primary" data-do="connect" data-url="' + esc(a.url) + '"' + (a.linking ? " disabled" : "") + ">เชื่อมต่อ</button>" : '<button data-do="connect" data-url="' + esc(a.url) + '" title="เชื่อมใหม่ (เช่น เปลี่ยนบัญชีในระบบ)">เชื่อมใหม่</button>')
    + '<button class="danger" data-do="remove" data-url="' + esc(a.url) + '" data-confirm="ลบ ' + esc(a.name) + ' ออกจากเครื่องนี้?">ลบ</button></div>').join("") : '<div class="muted">ยังไม่มี เพิ่มด้านล่าง</div>';
  if (!busy && document.activeElement?.id !== "conc") $("settings").innerHTML = '<div class="item"><div class="grow"><div class="name">ทำพร้อมกันได้</div><div class="small muted">งานที่รันพร้อมกันบนเครื่องนี้ (รวมทุกระบบ) มากไปจะกินโควตาเร็ว</div></div><select id="conc">' + [1, 2, 3, 4].map((n) => "<option" + (n === S.concurrency ? " selected" : "") + ">" + n + "</option>").join("") + "</select></div>"
    + '<div class="item"><div class="grow"><div class="name">เชื่อมต่ออัตโนมัติ</div><div class="small muted">ทุกครั้งที่เปิด worker เปิดหน้าอนุญาตของระบบที่ยังไม่ได้เชื่อม (หรือคีย์ถูกยกเลิก) ให้เอง ระบบที่ไม่ต้องการ ปิดสวิตช์หรือลบออก</div></div><label class="switch"><input type="checkbox" id="autoconn"' + (S.autoConnect ? " checked" : "") + "><span></span></label></div>"
    + '<div class="item"><div class="grow"><div class="name">ค้นโฉนดบน LandsMaps</div><div class="small muted">' + (S.landsmaps.browser ? "ให้ระบบที่เชื่อมไว้ส่งเลขโฉนดมาค้นผ่านเครื่องนี้ (ใช้ได้ทั้งทีมของระบบนั้น) เปิด Chrome/Edge เบื้องหลังด้วยโปรไฟล์เปล่า เข้าได้เฉพาะ LandsMaps ไม่ใช้ AI • LandsMaps ให้ค้นได้ 20 ครั้งต่อวัน" + (S.landsmaps.limitedUntil ? ' <span style="color:var(--amber)">• วันนี้ครบแล้ว รับใหม่ ' + time(S.landsmaps.limitedUntil) + "</span>" : "") : "ต้องมี Chrome หรือ Edge บนเครื่องนี้ก่อน") + '</div></div><label class="switch"><input type="checkbox" id="landsmaps"' + (S.landsmaps.on ? " checked" : "") + (S.landsmaps.browser || S.landsmaps.on ? "" : " disabled") + "><span></span></label></div>"
    + (S.autostart === null ? "" : '<div class="item"><div class="grow"><div class="name">เปิดเองตอนเปิดเครื่อง</div><div class="small muted">เริ่มทำงานพร้อมไอคอนที่มุมจอทุกครั้งที่ล็อกอิน</div></div><label class="switch"><input type="checkbox" id="auto"' + (S.autostart ? " checked" : "") + "><span></span></label></div>")
    + '<div class="item"><div class="grow"><div class="name">เวอร์ชัน ' + esc(S.version) + '</div><div class="small muted">' + updateLine(S.update) + "</div></div>"
    + (S.update.status === "available" || S.update.status === "error" && S.update.latest && S.update.latest !== S.version ? '<button class="primary" data-do="update-now">อัปเดตเลย</button>' : "")
    + '<button data-do="check-update"' + (["checking", "installing", "restarting"].includes(S.update.status) ? " disabled" : "") + ">ตรวจอัปเดต</button></div>"
    + '<div class="item"><div class="grow"><div class="name">อัปเดตอัตโนมัติ</div><div class="small muted">ติดตั้งเวอร์ชันใหม่เองเมื่อว่างงาน แล้วเปิดใหม่ (งานช่วงนั้นไปใช้ API ชั่วครู่)</div></div><label class="switch"><input type="checkbox" id="autoup"' + (S.update.auto ? " checked" : "") + "><span></span></label></div>"
    + '<div class="item"><div class="grow"><div class="name">ปิด worker</div><div class="small muted">หยุดทั้งหมดจนกว่าจะเปิดใหม่ (' + (S.platform === "win32" ? "เมนู Start" : S.platform === "darwin" ? "Spotlight / ~/Applications" : "เมนูแอป หรือคำสั่ง homeday-ai-worker open") + ' › Homeday AI Worker) ระหว่างนั้นงานไปใช้ API</div></div><button class="danger" data-do="quit" data-confirm="ปิด Homeday AI Worker?">ปิด</button></div>'
    + '<div class="item"><div class="grow"><div class="name">ถอนการติดตั้ง</div><div class="small muted">เอา worker ออกจากเครื่องนี้: ไม่เปิดเองตอนล็อกอิน ลบคำสั่ง homeday-ai-worker ข้อมูล และการเชื่อมต่อ (แล้วลบโฟลเดอร์โปรแกรมเองได้)</div></div><button class="danger" data-do="uninstall" data-confirm="ถอน Homeday AI Worker ออกจากเครื่องนี้? การเชื่อมต่อทั้งหมดจะถูกลบ">ถอนการติดตั้ง</button></div>';
  $("jobsact").innerHTML = S.recentTotal ? '<button class="danger" data-do="clear-jobs" data-confirm="ล้างประวัติงานทั้งหมด ' + S.recentTotal + ' งาน?">ล้างทั้งหมด</button>' : "";
  $("jobs").innerHTML = (S.running.length || S.recent.length) ? "<table><tr><th>ระบบ</th><th>งาน</th><th>AI</th><th>ผล</th><th>เมื่อ</th><th></th></tr>"
    + S.running.map((r) => "<tr><td>" + esc(r.app) + "</td><td>" + esc(r.label) + "</td><td>" + esc(r.engine + " " + r.model) + '</td><td><span class="badge blue">กำลังทำ ' + Math.round((Date.now() - r.startedAt) / 1000) + " วิ</span></td><td>" + time(r.startedAt) + "</td><td></td></tr>").join("")
    + S.recent.map((r) => "<tr><td>" + esc(r.app) + "</td><td>" + esc(r.label) + "</td><td>" + esc(r.model || r.engine) + "</td><td>" + (r.ok ? '<span class="badge green">สำเร็จ</span> ' + r.seconds + " วิ" + (r.searches ? " • ค้น " + r.searches : "") : '<span class="badge red">ไม่สำเร็จ</span> <span class="tiny muted">' + esc(r.error) + "</span>") + "</td><td>" + time(r.at) + '</td><td><button class="x" title="ลบงานนี้ออกจากประวัติ" data-do="clear-job" data-key="' + esc(r.key) + '">✕</button></td></tr>').join("") + "</table>"
    + (S.recentTotal > S.recent.length ? '<div class="tiny muted" style="margin-top:6px">แสดง ' + S.recent.length + " งานล่าสุดจาก " + S.recentTotal + " งาน</div>" : "")
    : '<div class="muted">ยังไม่มีงานใน 7 วันที่ผ่านมา</div>';
  const log = $("log"), bottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
  log.textContent = S.log.join("\\n"); if (bottom) log.scrollTop = log.scrollHeight;
}
async function load() { if (!busy) { try { S = await (await fetch("/api/state")).json(); } catch { $("hsub").textContent = "worker ปิดอยู่"; $("hdot").style.background = "#9ca3af"; } draw(); } setTimeout(load, 2000); }
load();
</script></body></html>`;
