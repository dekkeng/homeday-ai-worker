# Homeday AI Worker protocol, version 1

How a web app hands AI work to its users' computers that run `homeday-ai-worker`. The SDKs in [sdk/](sdk/README.md)
(JavaScript, Python, PHP) implement the app's side; this is what they do, for writing one in another language. The worker only makes outgoing HTTPS requests, so no port is opened on the computer.
The app never reaches the computer; it waits on its own queue and falls back to its API when no worker answers.

## Connecting

A computer gets a token for one app and one user in either of two ways. The app makes the token
(`hdw_` + 32 random bytes, base64url), stores **only its SHA-256 hash** on a row tied to that user, and
hands it to the worker once.

### Linking from the browser (the usual way)

Like a desktop app signing in with OAuth (loopback redirect + PKCE, RFC 8252 / 7636):

1. `GET <endpoint>` (no token) answers who the app is and where its "allow this computer" page is:
   `{"protocol": 1, "name": "My App", "link": "https://<app>/ai-worker/link"}`. The page must be on the same
   origin as the endpoint.
2. The worker makes `verifier` (32 random bytes, base64url), `challenge = base64url(sha256(verifier))` and a random
   `state`, listens on `http://127.0.0.1:<random port>/callback`, and opens in the browser:
   `<link>?name=<computer>&challenge=<challenge>&state=<state>&callback=http://127.0.0.1:<port>/callback`
3. The page, signed in (it sends people to sign in first and back), checks that `callback` is
   `http://127.0.0.1:<port>/callback` or `http://localhost:<port>/callback` and nothing else, and asks "allow this
   computer to run your AI work?". On **allow** it stores a one-time `code` (only its hash, with the challenge, for
   10 minutes) and redirects to `callback?code=<code>&state=<state>`; on **deny** to `callback?error=denied&state=…`.
4. The worker checks `state`, then `POST <endpoint>` `{"action": "link", "code": "...", "verifier": "..."}` (the
   only call without a token). The app answers, once per code, `{"token": "hdw_…", "name": "...", "account": "..."}`
   when `sha256(verifier)` matches; otherwise `400`. The token never passes through the browser.

### A key (no browser on that computer)

The user creates a key in the app (shown once):

```
hdw1.<base64url of {"u": "<endpoint URL>", "t": "<token>", "n": "<app name>"}>
```

and pastes it in the worker's status page ("เพิ่มระบบ") or runs `homeday-ai-worker add <key>`; the worker checks
it with one `poll` (free 0) and saves it.

Apart from `GET` and `link`, every request carries `Authorization: Bearer <token>`. An unknown or revoked token
gets `401`. Revoking the row in the app stops the computer at its next poll.

**An AI plan belongs to one person.** An app must hand a user's work only to that user's own computers, never one
person's computer to everyone.

## Endpoint

One URL per app, by convention `https://<app>/api/ai-worker`. Apart from the `GET` above, every call is `POST` with a JSON body
`{"action": "...", ...}` and gets JSON back. Errors: `{"error": "message"}` with a 4xx/5xx status.

### `poll`: check in and take work (every 10 seconds unless the computer's owner set another interval for the app)

```json
{ "action": "poll", "free": 2, "running": [41, 42],
  "info": { "name": "OFFICE-PC", "worker": "1.0.0", "protocol": 1, "engines": "claude,codex",
            "claude": "2.1.337", "codex": "0.99.0", "plan": "claude:max codex:ChatGPT",
            "can": { "claude": "web,input", "codex": "web,input,image" }, "models": { "claude": "sonnet,opus,haiku", "ollama": "gemma3:latest,qwen2.5:3b" },
            "defaults": { "text": "claude", "image": "codex" },
            "poll": 10, "concurrency": 2, "os": "win32" } }
```

`info.poll` is how often (seconds, 5 to 86400) the worker asks this app for work while it runs none of its jobs: the
computer's owner sets it per app (10 by default). While a job of the app runs it asks at least every 10 seconds
(heartbeat, `stop`), and once more right after its last job ends. Count the computer online for that long after it was
last seen (plus your margin), and expect a job queued now to start by then.

The app marks the computer as seen, keeps `running` jobs alive (heartbeat), and hands at most `free` queued jobs of
the computer's owner whose `engine` is in `info.engines` and can do what the job asks (`info.can`: `web` = web
search, `input` = pictures/PDFs in, `image` = pictures out, `video` = videos out).
`info.<engine>` is that engine's version; `info.models` lists, per engine, the models it offers on that computer (Claude
Code's aliases, Codex's account list, `agy models`, `gemini models list`, Copilot CLI's list, Ollama's pulled models; at most 30), for an
app that lets people pick one. Computer ids are the app's own (numbers or strings such as uuids).

A job that names no engine (and no model): when `info.defaults` is there (worker 1.2.2+, even `{}`), the app hands it
with `engine: ""` if any of the computer's engines can do it, and the worker runs it on the AI and model its owner set
for the job's kind (text, image or video), else on its first ready engine that can; `finish.engine` / `finish.model`
say which ran. `info.defaults` shows the AI set per kind. An older worker gets the first engine that can, named.

```json
{ "status": "active", "limitedUntil": null,
  "jobs": [ { "id": 43, "engine": "claude", "model": "sonnet", "system": "...", "prompt": "...", "label": "ประเมินราคา P-12",
              "tools": ["web"], "maxTurns": 40, "input": true } ],
  "stop": [41] }
```

| job field  | meaning |
|------------|---------|
| `id`       | integer, unique within the app |
| `engine`   | `claude` (Claude Code), `codex` (Codex CLI, ChatGPT plan), `antigravity` (Google Antigravity CLI, personal Google account), `gemini` (Gemini CLI, a company's Google account), `copilot` (GitHub Copilot CLI), `ollama` (local models); empty = the worker picks (see above) |
| `model`    | a model id for `engine` (claude: `sonnet` / `opus` / `haiku` or a full id); empty or `default` = that engine's own default (claude: sonnet; ollama: the first model pulled). With no `engine`, the worker's default for the kind brings its model |
| `system`   | system instructions |
| `prompt`   | the user message text |
| `tools`    | `"web"` = may search the web and open pages; `"image"` = an image job, may create pictures (codex); `"video"` = a video job (no engine makes videos yet). No `image` / `video` = a text job. Nothing else exists: the worker never lets a model read files or run commands |
| `maxTurns` | optional cap on model turns |
| `input`    | `true` = the job has pictures/PDFs: fetch them with `input` |

`stop` lists running ids the app no longer wants (cancelled, or it fell back to its API): the worker kills them.
`limitedUntil` set in the future = the app thinks the plan's limit is reached and hands no work until then.

`retry: true` in a poll (worker 1.2.5+, sent once): the computer's owner says the limit came back early. The app clears
that computer's `limitedUntil` and answers this same poll as usual, with jobs. If the limit is not back, the next job's
`finish` has `limited: true` again and the pause starts anew. An app that ignores `retry` keeps its pause.

### `input`: a job's pictures and PDFs

`{"action": "input", "id": 43}` → `{"content": [blocks]}`. Blocks are Claude content blocks:
`{"type":"text","text":...}`, `{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":...}}`,
`{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":...}}`. Only for a running job of
this computer. Apps should keep these in memory only and not store decrypted files.

### `progress`: text written so far (also says whether to go on)

`{"action":"progress","id":43,"output":"..."}` → `{"keep": true}`. `keep: false` = stop the run.

### `finish`: the answer, or why there is none

```json
{ "action": "finish", "id": 43, "output": "...", "engine": "claude", "model": "claude-sonnet-5-5",
  "sources": ["https://..."], "searches": 6,
  "usage": { "duration_ms": 81234, "searches": 6, "engine": "claude" } }
```

`images`: the pictures the job created (`"image"` in its tools), as image content blocks
(`{"type":"image","source":{"type":"base64","media_type":"image/png","data":...}}`): a body can be tens of MB.

On failure `output` is `""` and `error` says why; `limited: true` (+ `resetsAt` ISO time when known) means the
plan's usage limit was hit: the app should pause that computer until then and use its API meanwhile.

`sources` are the addresses the web tools actually returned (Claude Code), or, for an engine that does not say,
the addresses the answer cites that the worker opened successfully. An app citing listings should accept only those.

### `lookup`: a deed search on LandsMaps (worker 1.3)

Not AI work: for an app whose server cannot reach LandsMaps (กรมที่ดิน), which refuses servers outside Thailand. A
computer takes these only after its owner switches "ค้นโฉนดบน LandsMaps" on. It then says `info.lookup: "landsmaps"` and adds
`"lookup": { "kinds": ["landsmaps"], "free": true }` to each `poll` (`free: false` while one runs; one at a time). When free, the
answer to the poll may carry one:

```json
{ "lookup": { "id": "5f0c…", "kind": "landsmaps", "province": "ระยอง", "district": "เมืองระยอง", "deedNo": "42987", "image": true } }
```

The worker searches the public page in a browser of its own (unseen, empty profile) and answers within about 45 seconds:

```json
{ "action": "lookup", "id": "5f0c…", "status": "found", "fields": { "01": "xxxx87", "08": "0 ไร่ 0 งาน 29.8 ตารางวา" }, "image": "<base64 JPEG>" }
```

`status` is `found` (`fields` by the page's own label keys, `Info.label.<key>`), `not_found`, or with a `message` `invalid`, `failed`
or `limited`. LandsMaps allows 20 searches a day to people who are not registered: after `limited` the worker polls with
`"free": false, "limitedUntil": "<ISO time>"` until the next day in Thailand. Do not spend them on batches. The app names only the place and the number: the address and the steps are fixed in the worker, which refuses
anything else. No plan is used, so an app may hand one computer the lookups of its whole team.

## What an app keeps

- connections: id, owner (user), name (from `info.name`), token hash, status (active/revoked), info, last seen,
  limited until.
- requests: id, owner, connection (optional: one machine only), engine, model, system, prompt, tools, maxTurns,
  has input, status (queued → running → done/failed, or expired/cancelled), output, sources, usage, error, times.
- The waiting side gives up (and uses its API) when a request is not claimed in time (e.g. 60 s for background
  work, ~15 s for chat), when a running one has no heartbeat for 2 minutes, or when the worker reports a failure.
  It closes the row first, so a late worker cannot write into it.
