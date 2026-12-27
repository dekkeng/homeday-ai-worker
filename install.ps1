# Homeday AI Worker: Windows setup. Installs Node.js and the AIs you choose (Claude Code, Codex, Google Antigravity,
# GitHub Copilot CLI, Ollama, Gemini CLI), signs them in, makes the homeday-ai-worker command, starts the worker at every
# sign-in, then opens its status page (where AIs can be added, updated and apps connected later).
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
# A command that is really there (VS Code's "copilot" only offers to install the CLI)
function Has($name) { $c = Get-Command $name -ErrorAction SilentlyContinue; return ($c -and $c.Source -notmatch 'copilot-shim') }
Remove-Item Env:ANTHROPIC_API_KEY, Env:OPENAI_API_KEY, Env:GEMINI_API_KEY, Env:GOOGLE_API_KEY -ErrorAction SilentlyContinue

$AIs = @(
  @{ id = 'claude';  cmd = 'claude';  label = 'Claude Code';         plan = 'แพ็กเกจ Claude Pro / Max';       pkg = '@anthropic-ai/claude-code' },
  @{ id = 'codex';   cmd = 'codex';   label = 'Codex';               plan = 'แพ็กเกจ ChatGPT Plus / Pro (สร้างรูปได้)'; pkg = '@openai/codex' },
  @{ id = 'antigravity'; cmd = 'agy'; label = 'Google Antigravity';  plan = 'บัญชี Google (ฟรี / Google AI Pro / Ultra)'; pkg = '' },
  @{ id = 'copilot'; cmd = 'copilot'; label = 'GitHub Copilot CLI';  plan = 'แพ็กเกจ GitHub Copilot';          pkg = '@github/copilot' },
  @{ id = 'ollama';  cmd = 'ollama';  label = 'Ollama';              plan = 'โมเดลในเครื่อง ฟรี (เครื่องต้องแรงพอ)'; pkg = '' },
  @{ id = 'gemini';  cmd = 'gemini';  label = 'Gemini CLI';          plan = 'เฉพาะบัญชี Google ขององค์กร (Gemini Code Assist)'; pkg = '@google/gemini-cli' }
)

Say ''
Say '=== ติดตั้ง Homeday AI Worker ==='
Say 'ให้เว็บที่คุณเชื่อมไว้ส่งงาน AI มาทำบนเครื่องนี้ ด้วยแพ็กเกจ AI รายเดือนของคุณเอง (หรือโมเดลในเครื่อง) ไม่เสียค่า API'
Say ''

Say '[1/5] Node.js'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) { winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements; Refresh-Path }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'ต้องมี Node.js ก่อน: ติดตั้งจาก https://nodejs.org (LTS) แล้วเปิดไฟล์นี้อีกครั้ง' }
}
$major = [int](((node -v) -replace '^v', '').Split('.')[0])
if ($major -lt 18) { Fail "Node.js เก่าไป (v$major) ต้อง 18 ขึ้นไป" }
Say "      Node.js v$major"

Say '[2/5] เลือก AI ที่จะใช้บนเครื่องนี้ (เพิ่ม/ปิด/อัปเดตทีหลังได้ในหน้าสถานะ)'
$have = @()
for ($i = 0; $i -lt $AIs.Count; $i++) {
  $a = $AIs[$i]
  $mark = if (Has $a.cmd) { $have += ($i + 1); ' [มีแล้ว]' } else { '' }
  Say ("      {0}) {1} - {2}{3}" -f ($i + 1), $a.label, $a.plan, $mark)
}
$default = if ($have.Count) { $have -join ',' } else { '1,2' }
$answer = Read-Host "      ใส่หมายเลข คั่นด้วยจุลภาค (Enter = $default)"
if ($answer -eq '') { $answer = $default }
$chosen = @($answer -split '[,\s]+' | Where-Object { $_ -match '^[1-6]$' } | ForEach-Object { [int]$_ } | Select-Object -Unique | ForEach-Object { $AIs[$_ - 1] })
if (-not $chosen.Count) { Say '      ไม่ได้เลือก: เลือกทีหลังในหน้าสถานะได้' }

Say '[3/5] ติดตั้งและล็อกอิน AI ที่เลือก'
foreach ($a in $chosen) {
  Say "      - $($a.label)"
  if (-not (Has $a.cmd)) {
    if ($a.id -eq 'ollama') {
      if (Get-Command winget -ErrorAction SilentlyContinue) { winget install -e --id Ollama.Ollama --accept-source-agreements --accept-package-agreements; Refresh-Path }
      else { Say '        ติดตั้ง Ollama จาก https://ollama.com/download แล้วกด "ตรวจใหม่" ในหน้าสถานะ'; continue }
    } elseif ($a.id -eq 'antigravity') {
      # Google's own installer (not on npm), in a PowerShell of its own: it changes settings of the one it runs in
      powershell.exe -NoProfile -Command 'irm https://antigravity.google/cli/install.ps1 | iex'; Refresh-Path
    } else { npm install -g "$($a.pkg)"; Refresh-Path }
  }
  if (-not (Has $a.cmd)) { Say "        ติดตั้ง $($a.label) ไม่สำเร็จ: ลองใหม่ในหน้าสถานะ (ปุ่มติดตั้ง)"; continue }
  switch ($a.id) {
    'claude' {
      $s = Invoke-Quiet { claude auth status }
      if ($s -notmatch '"loggedIn":\s*true') { Say '        ล็อกอินด้วยบัญชี Claude ที่จ่ายรายเดือน (เบราว์เซอร์จะเปิด)'; claude auth login --claudeai }
    }
    'codex' {
      Invoke-Quiet { codex login status } | Out-Null
      if ($LASTEXITCODE -ne 0) { Say '        ล็อกอิน ChatGPT (เลือก Sign in with ChatGPT)'; codex login }
    }
    'antigravity' {
      Invoke-Quiet { agy login --status } | Out-Null
      if ($LASTEXITCODE -ne 0) { Say '        ล็อกอินด้วยบัญชี Google (เบราว์เซอร์จะเปิด)'; agy login }
    }
    'gemini' {
      if (-not ($env:GOOGLE_CLOUD_PROJECT -or $env:GOOGLE_CLOUD_PROJECT_ID)) {
        Say '        Google เลิกให้บัญชีส่วนตัวใช้ Gemini CLI แล้ว: ใช้ Google Antigravity (ข้อ 3) แทน'
        Say '        บัญชีองค์กร: ตั้ง GOOGLE_CLOUD_PROJECT เป็นรหัสโปรเจกต์ขององค์กร แล้วรันไฟล์นี้อีกครั้ง'
      } elseif (-not (Test-Path (Join-Path $HOME '.gemini\oauth_creds.json'))) {
        Say '        Gemini จะเปิดขึ้นมา: เลือก Sign in with Google ล็อกอินด้วยบัญชีองค์กรในเบราว์เซอร์ แล้วพิมพ์ /quit เพื่อกลับมาที่นี่'
        gemini
      }
    }
    'copilot' {
      if (Ask '        ล็อกอิน GitHub สำหรับ Copilot ตอนนี้ไหม (ถ้าเคยล็อกอินแล้วตอบ n)') { copilot login }
    }
    'ollama' {
      $list = Invoke-Quiet { ollama list }
      if (($list -split "`n" | Where-Object { $_.Trim() }).Count -le 1) {
        if (Ask '        ยังไม่มีโมเดล ดาวน์โหลด gemma3 (ประมาณ 3 GB อ่านรูปได้) ไหม') { ollama pull gemma3 }
      }
    }
  }
}

Say '[4/5] คำสั่ง homeday-ai-worker และให้เปิดเองทุกครั้งที่ล็อกอิน Windows'
npm install -g "$Root" | Out-Null
Refresh-Path
if ($chosen.Count) { node "$Root\bin\homeday-ai-worker.mjs" engines (($chosen | ForEach-Object { $_.id }) -join ',') | Out-Null }
node "$Root\bin\homeday-ai-worker.mjs" install
if ($LASTEXITCODE -ne 0) { Fail 'ตั้งให้เปิดเองไม่สำเร็จ ดูข้อความด้านบน' }

Say '[5/5] เชื่อมกับเว็บ'
Say '      ในหน้าสถานะที่จะเปิดขึ้น ช่อง "เพิ่มระบบ": ใส่ที่อยู่เว็บที่รองรับ (เบราว์เซอร์จะเปิดหน้าอนุญาต) หรือวางคีย์ hdw1.… ที่เว็บนั้นให้มา'
Start-Sleep -Seconds 3
node "$Root\bin\homeday-ai-worker.mjs" open | Out-Null
Say ''
Say '=== เสร็จแล้ว === เปิดหน้าสถานะได้ทุกเมื่อ: คลิกไอคอน H หรือเมนู Start > Homeday AI Worker'
Say 'ถอนการติดตั้ง: ดับเบิลคลิก uninstall.cmd ในโฟลเดอร์นี้ หรือปุ่มถอนการติดตั้งในหน้าสถานะ'
