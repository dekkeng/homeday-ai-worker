#!/usr/bin/env bash
# Homeday AI Worker: removes it from this macOS / Linux computer (uninstall.cmd for Windows): the running worker,
# starting at sign-in, the Applications / menu entry, the homeday-ai-worker command, its data and connections.
#   bash uninstall.sh              everything
#   bash uninstall.sh --keep-data  keep the connections (a later install uses them)
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v node >/dev/null 2>&1 || { echo 'ไม่พบ Node.js'; exit 1; }
a=""
if [ -r /dev/tty ]; then read -r -p "ถอน Homeday AI Worker ออกจากเครื่องนี้ (รวมการเชื่อมต่อ)? (Y/n) " a </dev/tty || a=""; fi
case "$a" in "" | [yY]* | ใ*) ;; *) echo 'ยกเลิกแล้ว'; exit 0 ;; esac
node "$ROOT/bin/homeday-ai-worker.mjs" uninstall "$@"
