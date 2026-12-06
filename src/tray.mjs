import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "./config.mjs";
import { onLines } from "./engines/common.mjs";
import { log } from "./log.mjs";
import { HOME, ensureHome } from "./paths.mjs";
import { hub } from "./worker.mjs";

/*
 * The icon by the clock (Windows): a small PowerShell script with the system's own NotifyIcon, so nothing more is
 * installed. The worker writes what to show to tray-state.json; the script reads it every second and prints the
 * menu choice the user made ("open", "toggle", "quit") on its stdout. It closes itself when the worker is gone.
 * macOS and Linux have no icon yet: the status page (homeday-ai-worker open) does the same things.
 */

const STATE = join(HOME, "tray-state.json");
const SCRIPT = join(HOME, "tray.ps1");

const PS = String.raw`
param([string]$StatePath, [int]$Parent)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
function Send($t) { [Console]::Out.WriteLine($t); [Console]::Out.Flush() }
function New-Dot($hex) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#1f3a5f'))), 1, 1, 30, 30)
  $font = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
  $g.DrawString('H', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, 0, 30, 31), $sf)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($hex))), 19, 19, 12, 12)
  $g.DrawEllipse((New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 1.5), 19, 19, 12, 12)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{}
foreach ($c in @('#22c55e', '#3b82f6', '#f59e0b', '#ef4444', '#9ca3af')) { $icons[$c] = New-Dot $c }
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = $icons['#9ca3af']
$notify.Text = 'Homeday AI Worker'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$title = $menu.Items.Add('Homeday AI Worker'); $title.Enabled = $false
$status = $menu.Items.Add('...'); $status.Enabled = $false
[void]$menu.Items.Add('-')
$open = $menu.Items.Add('Open status and settings'); $open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
$open.add_Click({ Send 'open' })
$toggle = $menu.Items.Add('Pause'); $toggle.add_Click({ Send 'toggle' })
[void]$menu.Items.Add('-')
$quit = $menu.Items.Add('Quit'); $quit.add_Click({ Send 'quit' })
$notify.ContextMenuStrip = $menu
$notify.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Send 'open' } })
$notify.add_BalloonTipClicked({ Send 'open' })
$script:stamp = [datetime]::MinValue
$script:balloon = ''
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.add_Tick({
  if (-not (Get-Process -Id $Parent -ErrorAction SilentlyContinue)) { $notify.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }
  $info = Get-Item -LiteralPath $StatePath -ErrorAction SilentlyContinue
  if (-not $info -or $info.LastWriteTimeUtc -eq $script:stamp) { return }
  $script:stamp = $info.LastWriteTimeUtc
  try { $s = [System.IO.File]::ReadAllText($StatePath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json } catch { return }
  if ($s.quit) { $notify.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }
  if ($icons.ContainsKey($s.color)) { $notify.Icon = $icons[$s.color] }
  $tip = [string]$s.tip; if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 62) + [char]0x2026 }
  $notify.Text = $tip
  $status.Text = [string]$s.line
  $open.Text = [string]$s.openText
  $toggle.Text = [string]$s.toggleText
  $quit.Text = [string]$s.quitText
  if ($s.balloon -and $s.balloon -ne $script:balloon) { $script:balloon = $s.balloon; $notify.ShowBalloonTip(6000, 'Homeday AI Worker', [string]$s.balloon, [System.Windows.Forms.ToolTipIcon]::Info) }
})
$timer.Start()
$notify.Visible = $true
[System.Windows.Forms.Application]::Run()
$notify.Dispose()
`;

/** What the icon shows now: its colour, the tooltip, the menu's status line and a balloon for news. */
export function trayState(balloon = "") {
  const config = readConfig();
  const engines = Object.values(hub.engines);
  const ready = engines.filter((e) => e.ready);
  const live = [...hub.apps.entries()].filter(([, a]) => a.status === "active");
  const broken = [...hub.apps.values()].some((a) => a.status === "error" || a.status === "revoked");
  const limited = [...hub.apps.values()].some((a) => a.status === "limited");
  const running = [...hub.running.values()].filter(Boolean).length;
  const [color, line] = config.paused ? ["#f59e0b", "หยุดรับงานชั่วคราว"]
    : !ready.length ? ["#9ca3af", "ยังไม่มี AI ที่ล็อกอินไว้"]
    : running ? ["#3b82f6", `กำลังทำ ${running} งาน`]
    : limited ? ["#f59e0b", "โควตาแพ็กเกจหมดชั่วคราว"]
    : live.length ? ["#22c55e", `พร้อมรับงาน (${live.length} ระบบ)`]
    : broken ? ["#ef4444", "ติดต่อระบบไม่ได้ / คีย์ถูกยกเลิก"]
    : ["#9ca3af", "ยังไม่ได้เชื่อมกับระบบไหน"];
  return {
    color,
    line,
    tip: `Homeday AI Worker: ${line}`,
    openText: "เปิดหน้าสถานะและตั้งค่า",
    toggleText: config.paused ? "▶ เปิดรับงาน" : "⏸ หยุดรับงานชั่วคราว",
    quitText: "ปิด Homeday AI Worker",
    balloon,
  };
}

/** Shows the icon (Windows only) and handles its menu. Returns false when there is no icon on this system. */
export function startTray({ open, toggle, quit }) {
  if (process.platform !== "win32") return false;
  ensureHome();
  writeFileSync(SCRIPT, `﻿${PS}`);
  let balloon = "";
  let last = "";
  const write = (extra = {}) => {
    const data = JSON.stringify({ ...trayState(balloon), ...extra });
    if (data === last) return;
    last = data;
    try { writeFileSync(STATE, data, "utf8"); } catch { /* next change writes again */ }
  };
  // news worth a balloon: an app's key revoked, the plan's limit reached
  let before = new Map();
  hub.on("change", () => {
    for (const [url, a] of hub.apps) {
      const was = before.get(url);
      const name = readConfig().connections.find((c) => c.url === url)?.name || url;
      if (a.status === "revoked" && was !== "revoked") balloon = `${name}: คีย์ถูกยกเลิก กดเชื่อมต่อใหม่ในหน้าสถานะ`;
      if (a.status === "limited" && was !== "limited") balloon = `${name}: โควตาแพ็กเกจหมดชั่วคราว งานไปใช้ API จนกว่าจะรีเซ็ต`;
    }
    before = new Map([...hub.apps].map(([url, a]) => [url, a.status]));
    write();
  });
  hub.on("quit", () => write({ quit: true }));
  write();
  const timer = setInterval(write, 3000);
  timer.unref();

  let child = null;
  const launch = () => {
    child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", SCRIPT, STATE, String(process.pid)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    onLines(child.stdout, (line) => {
      const choice = line.trim();
      if (choice === "open") open();
      else if (choice === "toggle") toggle();
      else if (choice === "quit") quit();
    });
    child.stderr.on("data", (d) => log(`tray: ${String(d).trim().slice(0, 200)}`));
    child.on("exit", (code) => {
      // the icon went away by itself (Explorer restarted, a crash): bring it back
      if (!quitting) setTimeout(() => { last = ""; launch(); write(); }, 3000);
      else if (code) log(`tray exit ${code}`);
    });
  };
  let quitting = false;
  hub.on("quit", () => { quitting = true; });
  launch();
  return true;
}
