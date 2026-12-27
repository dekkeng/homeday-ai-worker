# SDK: ให้เว็บของคุณส่งงาน AI ไปที่ Homeday AI Worker

SDK ทำทุกอย่างตาม [PROTOCOL.md](../PROTOCOL.md) ให้แล้ว ได้แก่ endpoint, หน้าอนุญาต, คิวงาน, การแจกงานให้เครื่องที่ถูกคน และการรอคำตอบ
คุณแค่ต่อเข้ากับระบบล็อกอินของเว็บ

| ภาษา | ไฟล์ | ติดตั้ง | เก็บข้อมูล |
|---|---|---|---|
| JavaScript / TypeScript | [`js/index.mjs`](js/index.mjs) | `npm install https://github.com/dekkeng/homeday-ai-worker/releases/latest/download/homeday-ai-worker-server.tgz` | `MemoryStore`, `SqliteStore` (Node 22.5+) หรือเขียนเอง |
| Python 3.8+ | [`python/homeday_ai_worker.py`](python/homeday_ai_worker.py) | `pip install "git+https://github.com/dekkeng/homeday-ai-worker#subdirectory=sdk/python"` | `MemoryStore`, `SQLiteStore` หรือเขียนเอง |
| PHP 7.4+ | [`php/src/AiWorker.php`](php/src/AiWorker.php) | ดาวน์โหลด [AiWorker.php](https://github.com/dekkeng/homeday-ai-worker/releases/latest/download/AiWorker.php) | PDO: SQLite, MySQL / MariaDB, PostgreSQL |

ทุกภาษาไม่มี dependency และคัดลอกไฟล์เดียวไปวางในโปรเจกต์แทนการติดตั้งก็ได้

## 3 ขั้นตอน

1. **endpoint** ที่ `https://เว็บของคุณ/api/ai-worker` (รับ GET และ POST) worker จะคุยกับที่นี่
2. **หน้าอนุญาต** เช่น `https://เว็บของคุณ/ai-worker/link` ต้องอยู่โดเมนเดียวกับ endpoint
   ผู้ใช้ต้องล็อกอินก่อน และ SDK จะผูกเครื่องกับ user id ที่คุณส่งให้
3. **สั่งงาน** ด้วย `run()` (รอคำตอบ) หรือ `submit()` + `job()` (ไม่รอ)

ผู้ใช้เชื่อมเครื่องโดยเปิด Homeday AI Worker › **เพิ่มระบบ** › พิมพ์โดเมนของคุณ › กด **อนุญาต**
ถ้าเครื่องนั้นไม่มีเบราว์เซอร์ ให้สร้างคีย์ด้วย `createKey()` แล้วให้ผู้ใช้วางคีย์ในช่องเดียวกัน

> ตั้ง `secret` เป็นข้อความสุ่มยาวๆ ที่เหมือนกันทุกเซิร์ฟเวอร์ (เช่น `openssl rand -base64 32`) และเก็บไว้ใน environment variable ห้าม commit
> คำตอบที่มีรูปจะใหญ่หลาย MB ให้ endpoint รับ body ได้อย่างน้อย 50 MB

---

## JavaScript / TypeScript

```js
import { AiWorker, AiWorkerError, SqliteStore } from "homeday-ai-worker-server";

export const ai = new AiWorker({
  name: "My App",
  linkUrl: "https://app.example.com/ai-worker/link",
  secret: process.env.AI_WORKER_SECRET,
  store: new SqliteStore("ai-worker.db"),   // หลายเซิร์ฟเวอร์: เขียน store ของคุณเองตาม interface ใน index.d.ts
  lang: "th",                               // ภาษาของหน้าอนุญาต: "th" หรือ "en"
});
```

**Express**: วาง route นี้ไว้ก่อน `express.json()` หรือเพิ่ม limit เป็น 50mb

```js
app.all("/api/ai-worker", ai.node());
app.all("/ai-worker/link", (req, res) => {
  if (!req.user) return res.redirect("/login?next=" + encodeURIComponent(req.originalUrl));
  return ai.nodeLinkPage(req, res, { user: req.user.id, userLabel: req.user.email });
});
```

**Next.js (App Router)**

```js
// app/api/ai-worker/route.js
import { ai } from "@/lib/ai";
export const GET = (req) => ai.fetch(req);
export const POST = (req) => ai.fetch(req);

// app/ai-worker/link/route.js
import { ai } from "@/lib/ai";
import { getUser } from "@/lib/auth";
async function page(req) {
  const user = await getUser();
  if (!user) return Response.redirect(new URL("/login?next=" + encodeURIComponent(req.url), req.url));
  const url = new URL(req.url);
  const form = req.method === "POST" ? Object.fromEntries(await req.formData()) : {};
  const out = await ai.linkPage({ method: req.method, query: Object.fromEntries(url.searchParams), form, user: user.id, userLabel: user.email });
  return new Response(out.body, { status: out.status, headers: out.headers });
}
export { page as GET, page as POST };
```

**สั่งงาน**

```js
try {
  const r = await ai.run({
    user: user.id,
    prompt: "เขียนคำบรรยายสินค้านี้",
    system: "ตอบเป็นภาษาไทย สั้นๆ",
    engine: "claude",                       // ไม่ใส่ = AI ตัวไหนก็ได้ที่เครื่องนั้นมีและทำงานนี้ได้
    tools: ["web"],                         // ให้ค้นเว็บได้
    images: [{ data: buffer, mediaType: "image/jpeg" }],   // รูป / PDF ให้ AI อ่าน
  }, { wait: 30_000, onProgress: (text) => console.log(text) });
  console.log(r.output, r.engine, r.model, r.sources);
} catch (e) {
  if (e instanceof AiWorkerError && e.code === "no_worker") { /* ไม่มีเครื่องรับงาน: ใช้ API ของคุณแทน */ }
}

// สร้างรูป: เครื่องจะใช้ AI ที่ตั้งไว้สำหรับงานรูป (เช่น Codex กับแพ็กเกจ ChatGPT)
const pic = await ai.run({ user: user.id, prompt: "ภาพแมวส้มนอนบนโซฟา สไตล์สีน้ำ", kind: "image" }, { wait: 30_000, timeout: 5 * 60_000 });
const png = Buffer.from(pic.images[0].source.data, "base64");
```

API อื่นๆ:

- `submit(job)` คืน id
- `job(id)` คืนสถานะ `queued` / `running` / `done` / `failed` / `expired` / `cancelled` พร้อม `output` ที่เขียนไปแล้ว
- `cancel(id)`
- `computers(user)` คืนรายการเครื่องของผู้ใช้ และบอกว่าเครื่องไหนออนไลน์
- `revoke(user, id)` ยกเลิกเครื่อง
- `createKey(user, { endpoint })` สร้างคีย์ `hdw1.…`
- `ready(user, job)` คืนเครื่องที่จะรับงานนี้ได้ตอนนี้ (เปิดอยู่ ไม่ติดโควตา มี AI ที่ทำงานนั้นได้) หรือ `null` ใช้เช็กก่อนส่งงาน จะได้ไม่ต้องรอเปล่า
- `prune({ days: 14 })` ลบงานเก่า (store ต้องมี `prune`)

**แสดงคำตอบทีละส่วน** (เช่น ส่งต่อเป็น SSE ให้เบราว์เซอร์):

```js
for await (const e of ai.stream({ user: user.id, prompt, models: { claude: "opus" } }, { wait: 60_000, signal: req.signal })) {
  if (e.type === "text") send(e.text);           // ข้อความที่เพิ่งเขียนเพิ่ม
  if (e.type === "done") console.log(e.engine, e.model);
}
// หยุดกลางทาง (break, error หรือ signal) = ยกเลิกงาน เครื่องจะได้คำสั่งหยุดในรอบถัดไป
```

ตัวเลือกการรอของ `run()` / `stream()`:
- `wait`: รอให้เครื่องรับงานได้นานเท่าไร
- `keepWaiting(job)` และ `maxWait`: รอต่อถ้าเครื่องยังเปิดอยู่แต่งานเต็ม (เช่น งานสร้างภาพที่ต่อคิวกัน)
- `runTimeout`: เวลาสูงสุดหลังเครื่องรับงาน
- `timeout`: เวลาสูงสุดทั้งหมด
- `signal`: สั่งยกเลิก

**ระบบที่มีหน้าและฐานข้อมูลของตัวเองอยู่แล้ว**
- `new AiWorker({ hashToken })` ให้ใช้วิธี hash token แบบเดิมของคุณได้ เครื่องที่เชื่อมไว้แล้วไม่ต้องเชื่อมใหม่
- `parseLinkRequest(query)` + `allowLink({ user, request })` ใช้ทำหน้าอนุญาตเองแทน `linkPage()` ได้ (คืนที่อยู่ที่ต้อง redirect กลับไปหา worker)
- งานที่ไม่ระบุ `engine` ใส่ `models: { claude: "opus", ollama: "gemma3" }` ได้ เครื่องจะใช้โมเดลตาม AI ที่รับงานนั้น
- worker รุ่นเก่าที่ไม่ส่ง `info.engines` จะนับว่ามี Claude Code

ดูชนิดข้อมูลทั้งหมดใน [`js/index.d.ts`](js/index.d.ts) และตัวอย่างที่รันได้ใน [`js/examples/server.mjs`](js/examples/server.mjs)

---

## Python

```python
import os
from homeday_ai_worker import AiWorker, AiWorkerError, SQLiteStore

ai = AiWorker(name="My App", link_url="https://app.example.com/ai-worker/link",
              secret=os.environ["AI_WORKER_SECRET"], store=SQLiteStore("ai-worker.db"), lang="th")
```

**Flask**

```python
from flask import Flask, request, Response, jsonify, redirect
app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 60 * 1024 * 1024

@app.route("/api/ai-worker", methods=["GET", "POST"])
def ai_worker():
    status, body = ai.handle(request.method, request.get_json(silent=True) or {}, request.headers.get("Authorization", ""))
    return jsonify(body), status

@app.route("/ai-worker/link", methods=["GET", "POST"])
def ai_worker_link():
    if not current_user.is_authenticated:
        return redirect("/login?next=" + request.full_path)
    status, headers, page = ai.link_page(request.method, request.args.to_dict(), request.form.to_dict(), current_user.id, current_user.email)
    return Response(page, status, headers)
```

**Django**

```python
import json
from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.contrib.auth.views import redirect_to_login

@csrf_exempt  # worker เรียกด้วย token ไม่มี cookie
def ai_worker(request):
    body = json.loads(request.body or b"{}") if request.method == "POST" else {}
    status, out = ai.handle(request.method, body, request.headers.get("Authorization", ""))
    return JsonResponse(out, status=status)

@csrf_exempt  # หน้าอนุญาตมีลายเซ็นของตัวเองแล้ว
def ai_worker_link(request):
    if not request.user.is_authenticated:
        return redirect_to_login(request.get_full_path())
    status, headers, page = ai.link_page(request.method, request.GET.dict(), request.POST.dict(), request.user.pk, request.user.email)
    resp = HttpResponse(page, status=status)
    for k, v in headers.items():
        resp[k] = v
    return resp
```

**FastAPI**: `run()` เป็นฟังก์ชันแบบรอ ให้ประกาศ route เป็น `def` (ไม่ใช่ `async def`) เพื่อให้รันใน threadpool

```python
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
app = FastAPI()

@app.api_route("/api/ai-worker", methods=["GET", "POST"])
async def ai_worker(request: Request):
    body = await request.json() if request.method == "POST" else {}
    status, out = ai.handle(request.method, body, request.headers.get("authorization", ""))
    return JSONResponse(out, status_code=status)

@app.api_route("/ai-worker/link", methods=["GET", "POST"])
async def ai_worker_link(request: Request):
    user = get_user(request)          # ระบบล็อกอินของคุณ
    form = dict(await request.form()) if request.method == "POST" else {}
    status, headers, page = ai.link_page(request.method, dict(request.query_params), form, user and user.id, user and user.email)
    return Response(page, status_code=status, headers=headers)
```

**สั่งงาน**

```python
try:
    r = ai.run(user.id, "สรุปบทความนี้: …", system="ตอบภาษาไทย", tools=["web"], wait=30)
    print(r["output"], r["engine"])
except AiWorkerError as e:
    if e.code == "no_worker":
        ...  # ใช้ API ของคุณแทน

pic = ai.run(user.id, "โลโก้ร้านกาแฟ มินิมอล", kind="image", timeout=300)
png = base64.b64decode(pic["images"][0]["source"]["data"])
```

ตัวอย่างที่รันได้: [`python/examples/server.py`](python/examples/server.py)

---

## PHP

```php
require __DIR__ . '/AiWorker.php';   // หรือ composer autoload
use HomedayAiWorker\AiWorker;
use HomedayAiWorker\AiWorkerError;

$ai = new AiWorker([
    'name' => 'My App',
    'linkUrl' => 'https://app.example.com/ai-worker/link',
    'secret' => getenv('AI_WORKER_SECRET'),
    'pdo' => new PDO('mysql:host=localhost;dbname=app;charset=utf8mb4', 'user', 'pass'),   // หรือ sqlite:/path/ai-worker.db
    'lang' => 'th',
]);
```

**PHP ทั่วไป**

```php
// api/ai-worker.php
$ai->serveEndpoint();

// ai-worker/link.php (ผู้ใช้ต้องล็อกอินก่อน)
session_start();
if (empty($_SESSION['user_id'])) { header('Location: /login?next=' . urlencode($_SERVER['REQUEST_URI'])); exit; }
$ai->serveLinkPage($_SESSION['user_id'], $_SESSION['email'] ?? '');
```

**Laravel** (`routes/web.php`; ให้ยกเว้นสอง path นี้จาก CSRF middleware)

```php
Route::any('/api/ai-worker', function (Illuminate\Http\Request $r) use ($ai) {
    [$status, $body] = $ai->handle($r->method(), $r->json()->all(), $r->header('Authorization', ''));
    return response()->json($body, $status);
});
Route::any('/ai-worker/link', function (Illuminate\Http\Request $r) use ($ai) {
    [$status, $headers, $page] = $ai->linkPage($r->method(), $r->query(), $r->post(), auth()->id(), auth()->user()->email ?? '');
    return response($page, $status, $headers);
})->middleware('auth');
```

**WordPress** (ใน plugin หรือ `functions.php`)

```php
add_action('init', function () use ($ai) {
    $path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
    if ($path === '/api/ai-worker') { $ai->serveEndpoint(); exit; }
    if ($path === '/ai-worker/link') {
        if (!is_user_logged_in()) { wp_redirect(wp_login_url($_SERVER['REQUEST_URI'])); exit; }
        $ai->serveLinkPage(get_current_user_id(), wp_get_current_user()->user_email); exit;
    }
});
```

**สั่งงาน**

```php
try {
    set_time_limit(1300);
    $r = $ai->run(['user' => $userId, 'prompt' => 'แปลเป็นอังกฤษ: …', 'tools' => ['web']], 30);
    echo $r['output'];
} catch (AiWorkerError $e) {
    if ($e->codeName === 'no_worker') { /* ใช้ API ของคุณแทน */ }
}
```

ตัวอย่างที่รันได้: [`php/examples/index.php`](php/examples/index.php) (`php -S localhost:3000 index.php`)

---

## งานหนึ่งงานมีอะไรได้บ้าง

| ช่อง | ความหมาย |
|---|---|
| `user` | id ผู้ใช้ของเว็บคุณ งานจะไปที่เครื่องที่ผู้ใช้คนนี้อนุญาตไว้เท่านั้น |
| `prompt`, `system` | ข้อความที่สั่ง และคำสั่งระบบ |
| `kind` | ประเภทงาน: `text` (ค่าเริ่มต้น), `image` (สร้างรูป) หรือ `video` (สร้างวิดีโอ) |
| `engine` | `claude`, `codex`, `antigravity` (Gemini ด้วยบัญชี Google ส่วนตัว), `gemini` (บัญชีองค์กร), `copilot`, `ollama` ถ้าไม่ใส่ จะใช้ AI ที่เจ้าของเครื่องตั้งไว้สำหรับงานประเภทนั้น (ถ้าไม่ได้ตั้ง = ตัวแรกที่พร้อม) |
| `model` | ใส่คู่กับ `engine` เช่น `opus` (claude), `gemini-4-neon-high` (antigravity), `gemma3` (ollama) ไม่ใส่ = โมเดลเริ่มต้นของ AI ตัวนั้น ถ้าไม่ใส่ `engine` ก็ไม่ต้องใส่ ผลลัพธ์บอกว่าใช้ AI และโมเดลไหน |
| `tools` | `["web"]` = ค้นเว็บได้, `["image"]` = สร้างรูปได้ (codex) |
| `images` | รูป / PDF ให้ AI อ่าน |
| `computer` | ส่งไปที่เครื่องนี้เครื่องเดียว (id จาก `computers()`) |
| `label` | ชื่องานที่จะแสดงในหน้าสถานะของ worker |

ผลลัพธ์มี `output` (ข้อความ), `images` (รูปที่สร้าง, base64), `sources` (ลิงก์ที่ AI เปิดดูจริง), `engine`, `model` และ `usage`

## ข้อควรรู้

- **แพ็กเกจ AI เป็นของคนคนเดียว** SDK จึงส่งงานของผู้ใช้ไปที่เครื่องที่ผู้ใช้คนนั้นอนุญาตเท่านั้น อย่าใช้เครื่องของคนหนึ่งทำงานให้ทุกคน
- **มีหลายเซิร์ฟเวอร์** ให้ใช้ store ที่เก็บในฐานข้อมูลร่วมกัน (PHP PDO, Python SQLiteStore บนดิสก์ร่วม หรือ store ที่คุณเขียนเอง) และใช้ `secret` เดียวกัน
- **เครื่องที่ตั้งถามหางานช้า** เจ้าของเครื่องตั้งได้ว่าจะถามหางานจากเว็บของคุณทุกกี่วิ (ค่าเริ่มต้น 10 วิ ตั้งได้ถึงวันละครั้ง) `computers()` บอก `pollSeconds` และ `nextPollAt` (Python / PHP: `poll_seconds`, `next_poll_at`) ถ้าเครื่องถามช้ากว่า `wait` ของ `run()` ให้ใช้ `submit()` แล้วดูผลด้วย `job(id)` ทีหลัง หรือตั้ง `wait` ให้ยาวกว่าช่วงนั้น ไม่อย่างนั้นงานจะหมดเวลาเป็น `no_worker` ก่อนเครื่องมารับ
- **โควตาหมด** งานที่ชนโควตาได้ `code` เป็น `limited` และ SDK จะไม่ส่งงานไปเครื่องนั้นจนถึงเวลารีเซ็ต เจ้าของเครื่องกด "ลองใหม่ตอนนี้" ใน worker เพื่อให้รับงานต่อก่อนเวลาได้ SDK รุ่น 1.2.5 ขึ้นไปจัดการให้เอง ไม่ต้องเขียนอะไรเพิ่ม
- **ภาษาอื่น** ทำตาม [PROTOCOL.md](../PROTOCOL.md) ได้ โดยใช้ SDK ในนี้เป็นตัวอย่าง (แต่ละตัวยาวไม่ถึง 500 บรรทัด)
