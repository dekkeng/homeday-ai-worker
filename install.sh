#!/usr/bin/env bash
# Homeday AI Worker: macOS / Linux setup (install.ps1 for Windows). Installs Claude Code and/or Codex when missing,
# signs them in, makes the homeday-ai-worker command, starts the worker at every sign-in, then opens its status page.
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
unset ANTHROPIC_API_KEY OPENAI_API_KEY
ORIG_PATH="$PATH"
export PATH="$HOME/.local/bin:$PATH"
OS="$(uname -s)"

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

say ''
say '=== ติดตั้ง Homeday AI Worker ==='
say 'เครื่องนี้จะทำงาน AI ที่คุณสั่งในระบบของ Homeday ด้วยแพ็กเกจ Claude / ChatGPT รายเดือนของคุณ ไม่เสียค่า API'
say ''

say '[1/5] Node.js'
if ! command -v node >/dev/null 2>&1; then
  if [ "$OS" = Darwin ] && command -v brew >/dev/null 2>&1; then
    if ask '      ยังไม่มี ติดตั้ง Node.js ด้วย Homebrew ไหม'; then brew install node; fi
  fi
fi
command -v node >/dev/null 2>&1 || fail 'ต้องมี Node.js 18 ขึ้นไปก่อน: https://nodejs.org (macOS: brew install node • Linux: แพ็กเกจ nodejs ของระบบ หรือ nvm) แล้วรันไฟล์นี้อีกครั้ง'
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 18 ] || fail "Node.js เก่าไป (v$major) ต้อง 18 ขึ้นไป"
command -v npm >/dev/null 2>&1 || fail 'ไม่พบ npm (มากับ Node.js): ติดตั้ง npm แล้วรันไฟล์นี้อีกครั้ง'
say "      Node.js v$major"

say '[2/5] Claude Code (แพ็กเกจ Claude Pro / Max)'
if ! command -v claude >/dev/null 2>&1; then
  if ask '      ยังไม่มี ติดตั้ง Claude Code ไหม'; then npm_global @anthropic-ai/claude-code; fi
fi
if command -v claude >/dev/null 2>&1; then
  if ! claude auth status 2>/dev/null | grep -Eq '"loggedIn":[[:space:]]*true'; then
    say '      ล็อกอินด้วยบัญชี Claude ที่จ่ายรายเดือน (เบราว์เซอร์จะเปิด)'
    claude auth login --claudeai </dev/tty || true
  fi
fi

say '[3/5] Codex (แพ็กเกจ ChatGPT Plus / Pro)'
if ! command -v codex >/dev/null 2>&1; then
  if ask '      ยังไม่มี ติดตั้ง Codex ไหม'; then npm_global @openai/codex; fi
fi
if command -v codex >/dev/null 2>&1; then
  if ! codex login status >/dev/null 2>&1; then
    say '      ล็อกอิน ChatGPT (เลือก Sign in with ChatGPT)'
    codex login </dev/tty || true
  fi
fi

say '[4/5] คำสั่ง homeday-ai-worker และให้เปิดเองทุกครั้งที่ล็อกอิน'
npm_global "$ROOT" >/dev/null || fail 'ติดตั้งคำสั่ง homeday-ai-worker ไม่สำเร็จ ดูข้อความด้านบน'
node "$ROOT/bin/homeday-ai-worker.mjs" install || fail 'ตั้งให้เปิดเองไม่สำเร็จ ดูข้อความด้านบน'
# the command went into ~/.local/bin and that is not on this user's PATH: say how to add it
if [ -e "$HOME/.local/bin/homeday-ai-worker" ]; then
  case ":$ORIG_PATH:" in *":$HOME/.local/bin:"*) ;; *)
    say '      คำสั่งอยู่ที่ ~/.local/bin ซึ่งยังไม่อยู่ใน PATH: เพิ่มบรรทัดนี้ใน ~/.zshrc หรือ ~/.bashrc แล้วเปิด Terminal ใหม่'
    say '      export PATH="$HOME/.local/bin:$PATH"' ;;
  esac
fi

say '[5/5] เชื่อมกับระบบ'
say '      เบราว์เซอร์จะเปิดหน้าอนุญาตของ My Homeday / Content OS ให้เอง: ล็อกอินด้วยบัญชีของคุณแล้วกด "อนุญาต"'
say '      (ระบบที่ยังไม่ได้เชื่อมจะเปิดให้เองทุกครั้งที่เปิด worker ระบบที่ไม่ใช้ ปิดสวิตช์หรือลบในหน้าสถานะ)'
sleep 4
node "$ROOT/bin/homeday-ai-worker.mjs" open >/dev/null 2>&1 || true
say ''
if [ "$OS" = Darwin ]; then
  say '=== เสร็จแล้ว === เปิดหน้าสถานะได้ทุกเมื่อ: Spotlight › Homeday AI Worker หรือคำสั่ง homeday-ai-worker open'
else
  say '=== เสร็จแล้ว === เปิดหน้าสถานะได้ทุกเมื่อ: เมนูแอป › Homeday AI Worker หรือคำสั่ง homeday-ai-worker open'
fi
say "ถอนการติดตั้ง: bash \"$ROOT/uninstall.sh\" หรือปุ่มถอนการติดตั้งในหน้าสถานะ"
