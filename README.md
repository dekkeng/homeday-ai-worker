# Homeday AI Worker

ให้เว็บเรียกใช้ AI **บนคอมพิวเตอร์ของผู้ใช้เอง** ด้วยแพ็กเกจ AI ที่ผู้ใช้จ่ายอยู่แล้ว (หรือโมเดลฟรีในเครื่อง) แทนการจ่ายค่า API

```
เว็บของคุณ  ──งาน──▶  คิว  ◀──ถามหางานทุก 10 วิ (ตั้งได้ HTTPS ออกอย่างเดียว)──  Homeday AI Worker บนเครื่องผู้ใช้  ──▶  Claude / ChatGPT / Gemini / Copilot / Ollama
            ◀──คำตอบ (ข้อความ รูป ลิงก์)────────────────────────────
```

- worker ไม่เปิด port และเว็บไม่ต้องเข้าถึงเครื่องผู้ใช้ เครื่องเป็นฝ่ายถามหางานเอง
- งานของใคร ไปที่เครื่องที่คนนั้นอนุญาตไว้เท่านั้น
- ถ้าไม่มีเครื่องไหนรับงาน เว็บรู้ทันที แล้วใช้ API สำรองของตัวเองได้

## AI ที่รองรับ

| AI | id | จ่ายด้วย | ค้นเว็บ | อ่านรูป/PDF | สร้างรูป |
|---|---|---|:-:|:-:|:-:|
| Claude Code | `claude` | แพ็กเกจ Claude Pro / Max | ✓ | ✓ | |
| Codex | `codex` | แพ็กเกจ ChatGPT Plus / Pro | ✓ | รูป | ✓ |
| Gemini CLI | `gemini` | บัญชี Google (ฟรี / Google AI Pro) | ✓ | ✓ | |
| GitHub Copilot CLI | `copilot` | แพ็กเกจ GitHub Copilot | ✓ | ✓ | |
| Ollama | `ollama` | ฟรี รันในเครื่อง (เครื่องต้องแรงพอ) | | รูป (โมเดลที่อ่านรูปได้) | |

---

## สำหรับผู้ใช้: ติดตั้ง worker

1. **ดาวน์โหลด** [homeday-ai-worker.zip](https://github.com/dekkeng/homeday-ai-worker/releases/latest/download/homeday-ai-worker.zip)
   แล้วแตกไฟล์ไว้ในที่ที่จะไม่ย้าย เช่น `C:\homeday-ai-worker` หรือ `~/homeday-ai-worker`
2. **รันตัวติดตั้ง**
   - Windows: ดับเบิลคลิก `install.cmd`
   - macOS: ดับเบิลคลิก `install.command` (ครั้งแรกให้คลิกขวา › Open › Open) หรือรัน `bash install.sh`
   - Linux: `bash install.sh` (ต้องมี Node.js 18 ขึ้นไปก่อน)
3. **เลือก AI ที่จะใช้** ใส่หมายเลขคั่นด้วยจุลภาค เช่น `1,3` ตัวติดตั้งจะติดตั้ง AI ที่ยังไม่มีและพาไปล็อกอิน
   (เลือกไม่ครบก็ไม่เป็นไร เพิ่มทีหลังในหน้าสถานะได้)
4. **เชื่อมกับเว็บ** หน้าสถานะจะเปิดขึ้นมา ในช่อง **เพิ่มระบบ** ให้ใส่ที่อยู่เว็บ เช่น `app.example.com`
   เบราว์เซอร์จะเปิดหน้าอนุญาตของเว็บนั้น ล็อกอินแล้วกด **อนุญาต**
   (ถ้าเว็บให้คีย์ `hdw1.…` มา วางคีย์ในช่องเดียวกันได้เลย)

เสร็จแล้ว worker จะเปิดเองทุกครั้งที่ล็อกอินเครื่อง

- Windows มี **ไอคอน H** ที่มุมขวาล่าง คลิกเพื่อเปิดหน้าสถานะ คลิกขวาเพื่อหยุด/เปิดรับงาน
- macOS / Linux เปิดหน้าสถานะได้จาก Spotlight / เมนูแอป › **Homeday AI Worker** หรือรัน `homeday-ai-worker open`

### หน้าสถานะ

| ส่วน | ทำอะไรได้ |
|---|---|
| **AI บนเครื่องนี้** | เปิด/ปิด AI แต่ละตัว ติดตั้ง ล็อกอิน เปลี่ยนบัญชี **อัปเดต AI เป็นเวอร์ชันล่าสุด** (ถ้ามีเวอร์ชันใหม่จะขึ้นบอก) และ **ตั้ง AI เริ่มต้น** ของงานข้อความ งานรูป และงานวิดีโอ (ใช้เมื่อแอปไม่ระบุ AI) |
| **ระบบที่รับงาน** | เพิ่มเว็บ เชื่อมใหม่ ลบ เปิด/ปิดรับงานทีละเว็บ และ **ตั้งว่าจะถามหางานทุกกี่วิ** (ค่าเริ่มต้น 10 วิ ตั้งได้ถึงวันละครั้ง สำหรับเว็บที่ไม่ต้องรีบ) |
| **ตั้งค่า** | จำนวนงานที่ทำพร้อมกัน เชื่อมต่ออัตโนมัติ เปิดเองตอนเปิดเครื่อง อัปเดต worker อัตโนมัติ ปิด และถอนการติดตั้ง |
| **งาน** | งานที่กำลังทำและงานที่เสร็จแล้ว เก็บไว้ 7 วัน ลบทีละงาน (✕) หรือล้างทั้งหมดได้ |
| **บันทึกการทำงาน** | log ของ 24 ชั่วโมงล่าสุด |

หน้านี้เปิดได้จากเครื่องนี้เท่านั้น

### AI เริ่มต้น (เมื่อแอปไม่ระบุ AI)

ตั้งรวมทั้งเครื่อง แยกตามประเภทงาน แต่ละช่องเลือกได้ทั้ง AI และโมเดล จาก AI ตัวไหนก็ได้ที่เปิดใช้อยู่

- **งานข้อความ:** ตอบ เขียน สรุป ค้นเว็บ อ่านรูปหรือ PDF
- **งานรูป:** สร้างรูป
- **งานวิดีโอ:** สร้างวิดีโอ (ตอนนี้ยังไม่มี AI ในเครื่องที่ทำได้ ช่องนี้จึงยังใช้ไม่ได้)

กติกาคือ

1. แอประบุ AI มา → ใช้ AI นั้น กับโมเดลที่แอปส่งมา (ไม่ส่งโมเดล = โมเดลเริ่มต้นของ AI ตัวนั้น)
2. แอปไม่ระบุ AI บอกแค่ประเภทงาน → ใช้ AI และโมเดลที่ตั้งไว้ตรงนี้
3. ไม่ได้ตั้งไว้ หรือ AI ที่ตั้งไว้ทำงานนั้นไม่ได้ตอนนี้ (เช่น ยังไม่ได้ล็อกอิน หรืองานต้องค้นเว็บแต่ Ollama ค้นไม่ได้) → ใช้ AI ตัวแรกที่พร้อม

ตั้งได้ในหน้าสถานะ (เลือกจากรายชื่อโมเดลที่ AI แต่ละตัวในเครื่องมีให้ หรือพิมพ์ชื่อเอง) หรือใช้คำสั่ง เช่น `homeday-ai-worker default text claude opus` หรือ `homeday-ai-worker default image codex` (ใส่ `auto` เพื่อล้างค่า)

### อัปเดตและถอนการติดตั้ง

- **worker** อัปเดตตัวเองจาก GitHub Releases (ตรวจทุก 6 ชั่วโมง และรอให้งานที่ทำอยู่เสร็จก่อน) ปิดได้ในหน้าสถานะ
- **AI แต่ละตัว** อัปเดตได้ด้วยปุ่ม **อัปเดต** ในหน้าสถานะ
- **ถอนการติดตั้ง** กดปุ่มในหน้าสถานะ หรือรัน `uninstall.cmd` (Windows) / `bash uninstall.sh` (macOS, Linux)
  เพื่อลบ worker, การเปิดเองตอนล็อกอิน, คำสั่ง และข้อมูลทั้งหมด จากนั้นลบโฟลเดอร์โปรแกรมเอง
  และกดยกเลิกเครื่องนี้ในเว็บที่เคยเชื่อมไว้ด้วย

---

## สำหรับนักพัฒนา: ให้เว็บของคุณใช้ worker

ติดตั้ง SDK ของภาษาที่ใช้ (ไม่มี dependency) แล้วเพิ่ม 2 หน้า กับ 1 บรรทัดที่สั่งงาน

| ภาษา | ติดตั้ง |
|---|---|
| JavaScript / TypeScript (Node, Next.js, Express, Bun, Deno) | `npm install https://github.com/dekkeng/homeday-ai-worker/releases/latest/download/homeday-ai-worker-server.tgz` |
| Python (Flask, Django, FastAPI) | `pip install "git+https://github.com/dekkeng/homeday-ai-worker#subdirectory=sdk/python"` |
| PHP (เขียนเอง, Laravel, WordPress) | ดาวน์โหลด [AiWorker.php](https://github.com/dekkeng/homeday-ai-worker/releases/latest/download/AiWorker.php) แล้ว `require` |

```js
import { AiWorker, SqliteStore } from "homeday-ai-worker-server";

const ai = new AiWorker({
  name: "My App",                                     // ชื่อที่ผู้ใช้เห็นใน worker
  linkUrl: "https://app.example.com/ai-worker/link",  // หน้าอนุญาต (ข้อ 2)
  secret: process.env.AI_WORKER_SECRET,               // ข้อความสุ่มยาวๆ
  store: new SqliteStore("ai-worker.db"),
});

// 1. endpoint ที่ worker คุยด้วย (ต้องอยู่ที่ /api/ai-worker)
app.all("/api/ai-worker", ai.node());

// 2. หน้าอนุญาต: ผู้ใช้ต้องล็อกอินเว็บของคุณก่อน
app.all("/ai-worker/link", (req, res) => ai.nodeLinkPage(req, res, { user: req.user?.id, userLabel: req.user?.email }));

// 3. สั่งงาน
const { output } = await ai.run({ user: req.user.id, prompt: "สรุปข้อความนี้: …" });
```

ถ้าไม่มีเครื่องไหนรับงานภายในเวลาที่กำหนด `run()` จะ throw `AiWorkerError` ที่มี code `no_worker` ให้ใช้ API ของคุณแทนในกรณีนี้

ตัวอย่างครบทุกภาษา (Next.js, Express, Flask, Django, FastAPI, PHP, Laravel, WordPress) การส่งรูป การสร้างรูป
และการรับคำตอบทีละส่วน อยู่ใน **[sdk/README.md](sdk/README.md)** รายละเอียดของโปรโตคอล (สำหรับเขียน SDK ภาษาอื่นเอง) อยู่ใน **[PROTOCOL.md](PROTOCOL.md)**

ลองแบบเร็ว: `node sdk/js/examples/server.mjs` แล้วใน worker ให้เพิ่มระบบ `localhost:3000` จากนั้นเปิด http://localhost:3000

---

## คำสั่ง

| คำสั่ง | ทำอะไร |
|---|---|
| `homeday-ai-worker open` | เปิดหน้าสถานะ (และเปิด worker ถ้ายังไม่ทำงาน) |
| `homeday-ai-worker connect <ที่อยู่>` | เชื่อมเว็บผ่านเบราว์เซอร์ |
| `homeday-ai-worker add <คีย์>` | เชื่อมด้วยคีย์ `hdw1.…` |
| `homeday-ai-worker list` / `remove <เลข>` | ดู / ลบเว็บที่เชื่อมไว้ |
| `homeday-ai-worker poll <เลข> <ช่วงเวลา>` | ตั้งว่าจะถามหางานจากเว็บนั้นทุกกี่วิ เช่น `poll 1 1h` (`10s` ถึง `1d`) |
| `homeday-ai-worker engines [id,id]` | ดู / เลือก AI ที่ใช้ เช่น `engines claude,ollama` |
| `homeday-ai-worker default [text\|image\|video] [ai\|auto] [โมเดล]` | ดู / ตั้ง AI เริ่มต้นเมื่อแอปไม่ระบุ AI เช่น `default text ollama qwen2.5:3b` |
| `homeday-ai-worker status` | ดูว่า AI แต่ละตัวพร้อมไหม และเว็บแต่ละเว็บตอบไหม |
| `homeday-ai-worker run` | รันในหน้าต่างนี้ (Ctrl+C เพื่อหยุด) |
| `homeday-ai-worker install` / `uninstall` | ตั้งให้เปิดเองตอนล็อกอิน / ถอนออกจากเครื่อง |
| `homeday-ai-worker logs` | ดูบันทึกล่าสุด |
| `homeday-ai-worker update` | อัปเดต worker เดี๋ยวนี้ |

ไฟล์ตั้งค่าและข้อมูลอยู่ที่ `~/.homeday-ai-worker` • เปิดได้เครื่องละ 1 ตัว

ตัวแปรสภาพแวดล้อม (ไม่ตั้งก็ได้):

- `HOMEDAY_AI_WORKER_CONCURRENCY`
- `HOMEDAY_AI_WORKER_UI_PORT` (47815)
- `HOMEDAY_AI_WORKER_LOCK_PORT` (47814)
- `HOMEDAY_AI_WORKER_APPS` (เว็บที่ให้ขึ้นรายการไว้ตั้งแต่ติดตั้ง รูปแบบ `url|ชื่อ,url|ชื่อ` สำหรับองค์กรที่แจกเครื่องเอง)
- `CLAUDE_BIN`, `CODEX_BIN`, `GEMINI_BIN`, `COPILOT_BIN`, `OLLAMA_HOST`

## ความปลอดภัย

- **การเชื่อมต่อ** ใช้แบบเดียวกับแอปที่ล็อกอินผ่านเบราว์เซอร์ (OAuth loopback + PKCE): token ไม่ผ่านเบราว์เซอร์ และเว็บเก็บไว้แค่ hash
- **AI ทำได้แค่ตอบ** ค้นเว็บได้เมื่องานขอเท่านั้น อ่านไฟล์ในเครื่อง สั่งคำสั่ง หรือแก้ไฟล์ไม่ได้
  - ทุกตัวรันในโฟลเดอร์ว่างของงานนั้น
  - Claude Code ปิดเครื่องมืออื่นทั้งหมด
  - Codex รันใน sandbox แบบอ่านอย่างเดียว ไม่ใช้ config / MCP / plugin ของผู้ใช้ และปิด shell
  - Gemini ปิด shell และการเขียนไฟล์ด้วย policy
  - Copilot ไม่ให้ใช้ shell และเขียนไฟล์
- **ไม่ใช้ API key** ของผู้ใช้ (ลบออกจาก environment ก่อนรัน) เพื่อไม่ให้เสียค่า API โดยไม่รู้ตัว
- **รูปและไฟล์แนบ** ที่ต้องเขียนลงดิสก์ จะถูกลบเมื่องานจบ รูปที่ AI สร้างจะส่งกลับไปพร้อมคำตอบแล้วลบออกจากเครื่อง

## พัฒนา worker

- ไม่มี dependency (Node 18+)
- `npm test` ใช้ AI ปลอมใน `test/` และทดสอบ SDK กับ worker จริง
- ออกเวอร์ชันใหม่: แก้ `version` ใน `package.json` แล้ว commit และ push จากนั้นรัน `npm run release`
  ซึ่งจะสร้าง GitHub release พร้อมไฟล์ worker และไฟล์ SDK ทุกภาษา เครื่องผู้ใช้จะอัปเดตเองภายใน 6 ชั่วโมง
