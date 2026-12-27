#!/usr/bin/env bash
# Homeday AI Worker: macOS / Linux setup (install.ps1 for Windows). Installs the AIs you choose (Claude Code, Codex,
# Google Antigravity, GitHub Copilot CLI, Ollama, Gemini CLI), signs them in, makes the homeday-ai-worker command, starts the worker at
# every sign-in, then opens its status page (where AIs can be added, updated and apps connected later).
#   bash install.sh        (macOS: or double-click install.command)
# Nothing needs sudo: what cannot go into npm's global folder goes into ~/.local.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
say() { printf '%s\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$*"; exit 1; }
ask() {
  local a=""
  if [ -r /dev/tty ]; then read -r -p "$1 (Y/n) " a </dev/tty || a=""; fi
  case "$a" in "" | [yY]* | ใ*) return 0 ;; *) return 1 ;; esac
}
unset ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY GOOGLE_API_KEY
ORIG_PATH="$PATH"
export PATH="$HOME/.local/bin:$PATH"
OS="$(uname -s)"
has() { command -v "$1" >/dev/null 2>&1; }

# npm install -g where this user can write: npm's global folder, else ~/.local (bin in ~/.local/bin)
npm_global() {
  local root prefix
  root="$(npm root -g 2>/dev/null)"
  prefix="$(npm prefix -g 2>/dev/null)"
  if [ -n "$root" ] && [ -w "$root" ] && [ -w "$prefix/bin" ]; then
    npm install -g "$@"
  else
    mkdir -p "$HOME/.local/bin" "$HOME/.local/lib"
    npm install -g --prefix "$HOME/.local" "$@"
  fi
}

IDS=(claude codex antigravity copilot ollama gemini)
CMDS=(claude codex agy copilot ollama gemini)
LABELS=("Claude Code" "Codex" "Google Antigravity" "GitHub Copilot CLI" "Ollama" "Gemini CLI")
PLANS=("แพ็กเกจ Claude Pro / Max" "แพ็กเกจ ChatGPT Plus / Pro (สร้างรูปได้)" "บัญชี Google (ฟรี / Google AI Pro / Ultra)" "แพ็กเกจ GitHub Copilot" "โมเดลในเครื่อง ฟรี (เครื่องต้องแรงพอ)" "เฉพาะบัญชี Google ขององค์กร (Gemini Code Assist)")
PKGS=("@anthropic-ai/claude-code" "@openai/codex" "" "@github/copilot" "" "@google/gemini-cli")

say ''
say '=== ติดตั้ง Homeday AI Worker ==='
say 'ให้เว็บที่คุณเชื่อมไว้ส่งงาน AI มาทำบนเครื่องนี้ ด้วยแพ็กเกจ AI รายเดือนของคุณเอง (หรือโมเดลในเครื่อง) ไม่เสียค่า API'
say ''

say '[1/5] Node.js'
if ! has node; then
  if [ "$OS" = Darwin ] && has brew; then
    if ask '      ยังไม่มี ติดตั้ง Node.js ด้วย Homebrew ไหม'; then brew install node; fi
  fi
fi
has node || fail 'ต้องมี Node.js 18 ขึ้นไปก่อน: https://nodejs.org (macOS: brew install node • Linux: แพ็กเกจ nodejs ของระบบ หรือ nvm) แล้วรันไฟล์นี้อีกครั้ง'
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 18 ] || fail "Node.js เก่าไป (v$major) ต้อง 18 ขึ้นไป"
has npm || fail 'ไม่พบ npm (มากับ Node.js): ติดตั้ง npm แล้วรันไฟล์นี้อีกครั้ง'
say "      Node.js v$major"

say '[2/5] เลือก AI ที่จะใช้บนเครื่องนี้ (เพิ่ม/ปิด/อัปเดตทีหลังได้ในหน้าสถานะ)'
default=""
for i in 0 1 2 3 4 5; do
  mark=""
  if has "${CMDS[$i]}"; then mark=" [มีแล้ว]"; default="${default:+$default,}$((i + 1))"; fi
  say "      $((i + 1))) ${LABELS[$i]} - ${PLANS[$i]}$mark"
done
[ -n "$default" ] || default="1,2"
answer=""
if [ -r /dev/tty ]; then read -r -p "      ใส่หมายเลข คั่นด้วยจุลภาค (Enter = $default) " answer </dev/tty || answer=""; fi
[ -n "$answer" ] || answer="$default"
chosen=()
for n in $(printf '%s' "$answer" | tr ', ' '\n\n'); do
  case "$n" in [1-6]) id="${IDS[$((n - 1))]}"; case " ${chosen[*]:-} " in *" $id "*) ;; *) chosen+=("$id") ;; esac ;; esac
done
[ "${#chosen[@]}" -gt 0 ] || say '      ไม่ได้เลือก: เลือกทีหลังในหน้าสถานะได้'

say '[3/5] ติดตั้งและล็อกอิน AI ที่เลือก'
for id in "${chosen[@]:-}"; do
  [ -n "$id" ] || continue
  for i in 0 1 2 3 4 5; do [ "${IDS[$i]}" = "$id" ] && break; done
  say "      - ${LABELS[$i]}"
  cmd="${CMDS[$i]}"
  if ! has "$cmd"; then
    if [ "$id" = ollama ]; then
      if [ "$OS" = Darwin ] && has brew; then brew install ollama
      else say '        ติดตั้ง Ollama จาก https://ollama.com/download แล้วกด "ตรวจใหม่" ในหน้าสถานะ'; continue; fi
    elif [ "$id" = antigravity ]; then
      # Google's own installer (not on npm): puts agy in ~/.local/bin
      curl -fsSL https://antigravity.google/cli/install.sh | bash || true
    else
      npm_global "${PKGS[$i]}" || true
    fi
  fi
  has "$cmd" || { say "        ติดตั้ง ${LABELS[$i]} ไม่สำเร็จ: ลองใหม่ในหน้าสถานะ (ปุ่มติดตั้ง)"; continue; }
  case "$id" in
    claude)
      if ! claude auth status 2>/dev/null | grep -Eq '"loggedIn":[[:space:]]*true'; then
        say '        ล็อกอินด้วยบัญชี Claude ที่จ่ายรายเดือน (เบราว์เซอร์จะเปิด)'
        claude auth login --claudeai </dev/tty || true
      fi ;;
    codex)
      if ! codex login status >/dev/null 2>&1; then
        say '        ล็อกอิน ChatGPT (เลือก Sign in with ChatGPT)'
        codex login </dev/tty || true
      fi ;;
    antigravity)
      if ! agy login --status >/dev/null 2>&1; then
        say '        ล็อกอินด้วยบัญชี Google (เบราว์เซอร์จะเปิด)'
        agy login </dev/tty || true
      fi ;;
    gemini)
      if [ -z "${GOOGLE_CLOUD_PROJECT:-}${GOOGLE_CLOUD_PROJECT_ID:-}" ]; then
        say '        Google เลิกให้บัญชีส่วนตัวใช้ Gemini CLI แล้ว: ใช้ Google Antigravity (ข้อ 3) แทน'
        say '        บัญชีองค์กร: ตั้ง GOOGLE_CLOUD_PROJECT เป็นรหัสโปรเจกต์ขององค์กร แล้วรันไฟล์นี้อีกครั้ง'
      elif [ ! -f "$HOME/.gemini/oauth_creds.json" ]; then
        say '        Gemini จะเปิดขึ้นมา: เลือก Sign in with Google ล็อกอินด้วยบัญชีองค์กรในเบราว์เซอร์ แล้วพิมพ์ /quit เพื่อกลับมาที่นี่'
        gemini </dev/tty || true
      fi ;;
    copilot)
      if ask '        ล็อกอิน GitHub สำหรับ Copilot ตอนนี้ไหม (ถ้าเคยล็อกอินแล้วตอบ n)'; then copilot login </dev/tty || true; fi ;;
    ollama)
      if [ "$(ollama list 2>/dev/null | sed 1d | grep -c .)" = 0 ]; then
        if ask '        ยังไม่มีโมเดล ดาวน์โหลด gemma3 (ประมาณ 3 GB อ่านรูปได้) ไหม'; then ollama pull gemma3 || true; fi
      fi ;;
  esac
done

say '[4/5] คำสั่ง homeday-ai-worker และให้เปิดเองทุกครั้งที่ล็อกอิน'
npm_global "$ROOT" >/dev/null || fail 'ติดตั้งคำสั่ง homeday-ai-worker ไม่สำเร็จ ดูข้อความด้านบน'
if [ "${#chosen[@]}" -gt 0 ]; then node "$ROOT/bin/homeday-ai-worker.mjs" engines "$(IFS=,; printf '%s' "${chosen[*]}")" >/dev/null; fi
node "$ROOT/bin/homeday-ai-worker.mjs" install || fail 'ตั้งให้เปิดเองไม่สำเร็จ ดูข้อความด้านบน'
# the command went into ~/.local/bin and that is not on this user's PATH: say how to add it
if [ -e "$HOME/.local/bin/homeday-ai-worker" ]; then
  case ":$ORIG_PATH:" in *":$HOME/.local/bin:"*) ;; *)
    say '      คำสั่งอยู่ที่ ~/.local/bin ซึ่งยังไม่อยู่ใน PATH: เพิ่มบรรทัดนี้ใน ~/.zshrc หรือ ~/.bashrc แล้วเปิด Terminal ใหม่'
    say '      export PATH="$HOME/.local/bin:$PATH"' ;;
  esac
fi

say '[5/5] เชื่อมกับเว็บ'
say '      ในหน้าสถานะที่จะเปิดขึ้น ช่อง "เพิ่มระบบ": ใส่ที่อยู่เว็บที่รองรับ (เบราว์เซอร์จะเปิดหน้าอนุญาต) หรือวางคีย์ hdw1.… ที่เว็บนั้นให้มา'
sleep 3
node "$ROOT/bin/homeday-ai-worker.mjs" open >/dev/null 2>&1 || true
say ''
if [ "$OS" = Darwin ]; then
  say '=== เสร็จแล้ว === เปิดหน้าสถานะได้ทุกเมื่อ: Spotlight › Homeday AI Worker หรือคำสั่ง homeday-ai-worker open'
else
  say '=== เสร็จแล้ว === เปิดหน้าสถานะได้ทุกเมื่อ: เมนูแอป › Homeday AI Worker หรือคำสั่ง homeday-ai-worker open'
fi
say "ถอนการติดตั้ง: bash \"$ROOT/uninstall.sh\" หรือปุ่มถอนการติดตั้งในหน้าสถานะ"
