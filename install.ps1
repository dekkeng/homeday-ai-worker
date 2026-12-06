# Homeday AI Worker: Windows setup. Installs Node.js, Claude Code and/or Codex when missing, signs them in,
# makes the homeday-ai-worker command, starts the worker at every sign-in, then asks for connection keys.
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$Root = $PSScriptRoot
function Say($t) { Write-Host $t }
function Fail($t) { Write-Host ''; Write-Host $t -ForegroundColor Red; exit 1 }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') }
function Ask($q) { $a = Read-Host "$q (Y/n)"; return ($a -eq '' -or $a -match '^[yYใ]') }
# Runs a native command with stderr dropped. Windows PowerShell 5.1 turns redirected stderr lines into
# errors, which 'Stop' above would make fatal (codex login status prints "Logged in using ChatGPT" there).
function Invoke-Quiet([scriptblock]$Cmd) { $ErrorActionPreference = 'Continue'; & $Cmd 2>$null | Out-String }
Remove-Item Env:ANTHROPIC_API_KEY, Env:OPENAI_API_KEY -ErrorAction SilentlyContinue

Say ''
Say '=== ติดตั้ง Homeday AI Worker ==='
Say 'เครื่องนี้จะทำงาน AI ที่คุณสั่งในระบบของ Homeday ด้วยแพ็กเกจ Claude / ChatGPT รายเดือนของคุณ ไม่เสียค่า API'
Say ''

Say '[1/5] Node.js'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) { winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements; Refresh-Path }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'ต้องมี Node.js ก่อน: ติดตั้งจาก https://nodejs.org (LTS) แล้วเปิดไฟล์นี้อีกครั้ง' }
}
$major = [int](((node -v) -replace '^v', '').Split('.')[0])
if ($major -lt 18) { Fail "Node.js เก่าไป (v$major) ต้อง 18 ขึ้นไป" }
Say "      Node.js v$major"

Say '[2/5] Claude Code (แพ็กเกจ Claude Pro / Max)'
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
  if (Ask '      ยังไม่มี ติดตั้ง Claude Code ไหม') { npm install -g @anthropic-ai/claude-code; Refresh-Path }
}
if (Get-Command claude -ErrorAction SilentlyContinue) {
  $s = Invoke-Quiet { claude auth status }
  if ($s -notmatch '"loggedIn":\s*true') { Say '      ล็อกอินด้วยบัญชี Claude ที่จ่ายรายเดือน (เบราว์เซอร์จะเปิด)'; claude auth login --claudeai }
}

Say '[3/5] Codex (แพ็กเกจ ChatGPT Plus / Pro)'
if (-not (Get-Command codex -ErrorAction SilentlyContinue)) {
  if (Ask '      ยังไม่มี ติดตั้ง Codex ไหม') { npm install -g @openai/codex; Refresh-Path }
}
if (Get-Command codex -ErrorAction SilentlyContinue) {
  Invoke-Quiet { codex login status } | Out-Null
  if ($LASTEXITCODE -ne 0) { Say '      ล็อกอิน ChatGPT (เลือก Sign in with ChatGPT)'; codex login }
}

Say '[4/5] คำสั่ง homeday-ai-worker และให้เปิดเองทุกครั้งที่ล็อกอิน Windows'
npm install -g "$Root" | Out-Null
Refresh-Path
node "$Root\bin\homeday-ai-worker.mjs" install
if ($LASTEXITCODE -ne 0) { Fail 'ตั้งให้เปิดเองไม่สำเร็จ ดูข้อความด้านบน' }

Say '[5/5] เชื่อมกับระบบ'
Say '      เบราว์เซอร์จะเปิดหน้าอนุญาตของ My Homeday / Content OS ให้เอง: ล็อกอินด้วยบัญชีของคุณแล้วกด "อนุญาต"'
Say '      (ระบบที่ยังไม่ได้เชื่อมจะเปิดให้เองทุกครั้งที่เปิด worker ระบบที่ไม่ใช้ ปิดสวิตช์หรือลบในหน้าสถานะ)'
Start-Sleep -Seconds 4
node "$Root\bin\homeday-ai-worker.mjs" open | Out-Null
Say ''
Say '=== เสร็จแล้ว === เปิดหน้าสถานะได้ทุกเมื่อ: คลิกไอคอน H หรือเมนู Start > Homeday AI Worker'
Say 'ถอนการติดตั้ง: ดับเบิลคลิก uninstall.cmd ในโฟลเดอร์นี้ หรือปุ่มถอนการติดตั้งในหน้าสถานะ'
