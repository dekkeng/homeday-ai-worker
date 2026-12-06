import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BIN, HOME, ROOT, ensureHome } from "./paths.mjs";
import { holder } from "./instance.mjs";

/*
 * Start the worker by itself at every sign-in, and an entry to open its status page again after "ปิด worker":
 *   Windows  a Task Scheduler task (with the icon by the clock) and a Start menu shortcut
 *   macOS    a LaunchAgent and "Homeday AI Worker" in ~/Applications (Spotlight, Launchpad)
 *   Linux    a systemd user service (or, without systemd, an XDG autostart entry) and an applications-menu entry
 * The worker is restarted only when it crashes: "ปิด worker" (exit 0) stays closed. Processes it starts detached
 * (the one that starts the new version after an update) live on when it ends.
 */
const TASK = "Homeday AI Worker";
const AGENT = "th.co.homeday.ai-worker";
const UNIT = "homeday-ai-worker.service";

const home = () => homedir();
const startMenu = () => join(process.env.APPDATA || join(home(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", `${TASK}.lnk`);
const plistPath = () => join(home(), "Library", "LaunchAgents", `${AGENT}.plist`);
const macApp = () => join(home(), "Applications", `${TASK}.app`);
const unitPath = () => join(process.env.XDG_CONFIG_HOME || join(home(), ".config"), "systemd", "user", UNIT);
const autostartPath = () => join(process.env.XDG_CONFIG_HOME || join(home(), ".config"), "autostart", "homeday-ai-worker.desktop");
const menuEntry = () => join(process.env.XDG_DATA_HOME || join(home(), ".local", "share"), "applications", "homeday-ai-worker.desktop");
/** Everything this file may have put on the computer (uninstall removes them all). */
export const serviceFiles = () => [startMenu(), plistPath(), macApp(), unitPath(), autostartPath(), menuEntry()];

function powershell(script) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8" });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `PowerShell exit ${r.status}`);
  return r.stdout.trim();
}

/** Ends the worker running now: the pid it gives itself (a lock file's pid may belong to another program by now). */
export async function stopRunning() {
  const pid = (await holder())?.pid;
  if (!pid || pid === process.pid) return;
  try { process.kill(pid); } catch { return; /* gone, or another user's */ }
  for (let i = 0; i < 20 && (await holder()); i++) await new Promise((r) => setTimeout(r, 250));
}

const passEnv = ["HOMEDAY_AI_WORKER_CONCURRENCY", "CLAUDE_BIN", "CODEX_BIN", "HOMEDAY_AI_WORKER_HOME"].filter((k) => process.env[k]);
const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** A value in a .desktop Exec line: double-quoted, with \ " $ ` escaped. */
const q = (s) => `"${String(s).replace(/[\\"$`]/g, (c) => `\\${c}`)}"`;
/** A value in a systemd unit: double-quoted, \ and " escaped, and its own $ and % doubled. */
const sq = (s) => `"${String(s).replace(/[\\"]/g, (c) => `\\${c}`).replace(/\$/g, "$$$$").replace(/%/g, "%%")}"`;
const has = (cmd, args) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const systemdUser = () => process.platform === "linux" && has("systemctl", ["--user", "show-environment"]);
const uid = () => (typeof process.getuid === "function" ? process.getuid() : 0);
/** The worker with its status page, started on its own (Linux without systemd). */
const startDetached = () => spawn(process.execPath, [BIN, "tray"], { cwd: ROOT, detached: true, stdio: "ignore" }).unref();

/** "Homeday AI Worker" that opens the status page: in ~/Applications on macOS, the applications menu on Linux. */
function writeOpener() {
  if (process.platform === "darwin") {
    const contents = join(macApp(), "Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    writeFileSync(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>${TASK}</string><key>CFBundleIdentifier</key><string>${AGENT}.open</string>
<key>CFBundleExecutable</key><string>open-status</string><key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
`);
    const launcher = join(contents, "MacOS", "open-status");
    writeFileSync(launcher, `#!/bin/sh\nexec ${q(process.execPath)} ${q(BIN)} open\n`);
    chmodSync(launcher, 0o755);
  } else if (process.platform === "linux") {
    mkdirSync(join(menuEntry(), ".."), { recursive: true });
    writeFileSync(menuEntry(), `[Desktop Entry]\nType=Application\nName=${TASK}\nComment=Status and settings\nExec=${q(process.execPath)} ${q(BIN)} open\nTerminal=false\nCategories=Utility;\n`);
  }
}

/** start: false only registers it (the status page's switch, run from the worker that is already running). */
export async function install({ start = true } = {}) {
  ensureHome();
  if (process.platform === "win32") {
    // wscript runs node with no window and waits for it, so Task Scheduler restarts the worker if it crashes;
    // "tray" exits at once when a worker is already running, and opens its status page when asked to (--open)
    const vbs = join(HOME, "worker.vbs");
    writeFileSync(vbs, [
      'Set shell = CreateObject("WScript.Shell")',
      'Set env = shell.Environment("Process")',
      ...passEnv.map((k) => `env("${k}") = "${String(process.env[k]).replace(/"/g, "")}"`),
      `shell.CurrentDirectory = "${ROOT}"`,
      'extra = ""',
      'If WScript.Arguments.Count > 0 Then extra = " " & WScript.Arguments(0)',
      `code = shell.Run("""${process.execPath}"" ""${BIN}"" tray" & extra, 0, True)`,
      "WScript.Quit code",
    ].join("\r\n"));
    powershell([
      `$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '"${vbs}"'`,
      "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME",
      "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew",
      `Register-ScheduledTask -TaskName '${TASK}' -Action $action -Trigger $trigger -Settings $settings -Description 'Runs Homeday apps'' AI requests with your own Claude / ChatGPT plan' -Force | Out-Null`,
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${startMenu().replace(/'/g, "''")}')`,
      "$s.TargetPath = 'wscript.exe'",
      `$s.Arguments = '"${vbs}" --open'`,
      `$s.WorkingDirectory = '${ROOT.replace(/'/g, "''")}'`,
      "$s.Description = 'Homeday AI Worker: status and settings'",
      "$s.IconLocation = 'shell32.dll,15'",
      "$s.Save()",
    ].join("; "));
    if (!start) return `ตั้งแล้ว: เปิดเองทุกครั้งที่ล็อกอิน Windows • เปิดใหม่ได้จากเมนู Start › ${TASK}`;
    await stopRunning();
    powershell(`Start-ScheduledTask -TaskName '${TASK}'`);
    return `ติดตั้งแล้ว: "${TASK}" เปิดเองทุกครั้งที่ล็อกอิน Windows และเริ่มทำงานแล้ว (ไอคอน H ที่มุมขวาล่าง • เมนู Start › ${TASK})`;
  }
  writeOpener();
  if (process.platform === "darwin") {
    mkdirSync(join(plistPath(), ".."), { recursive: true });
    const envXml = passEnv.map((k) => `<key>${k}</key><string>${xml(process.env[k])}</string>`).join("");
    writeFileSync(plistPath(), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${AGENT}</string>
<key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(BIN)}</string><string>tray</string></array>
<key>WorkingDirectory</key><string>${xml(ROOT)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH)}</string>${envXml}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer>
<key>AbandonProcessGroup</key><true/>
<key>StandardOutPath</key><string>${xml(join(HOME, "launchd.out"))}</string><key>StandardErrorPath</key><string>${xml(join(HOME, "launchd.err"))}</string>
</dict></plist>
`);
    if (!start) return `ตั้งแล้ว: เปิดเองทุกครั้งที่ล็อกอิน macOS • เปิดหน้าสถานะได้จาก ~/Applications › ${TASK}`;
    spawnSync("launchctl", ["bootout", `gui/${uid()}/${AGENT}`], { stdio: "ignore" });
    await stopRunning();
    if (!has("launchctl", ["bootstrap", `gui/${uid()}`, plistPath()])) spawnSync("launchctl", ["load", "-w", plistPath()], { stdio: "ignore" });
    return `ติดตั้งแล้ว: เปิดเองทุกครั้งที่ล็อกอิน macOS และเริ่มทำงานแล้ว • เปิดหน้าสถานะ: Spotlight › ${TASK} หรือ homeday-ai-worker open`;
  }
  if (systemdUser()) {
    mkdirSync(join(unitPath(), ".."), { recursive: true });
    writeFileSync(unitPath(), `[Unit]
Description=Homeday AI Worker

[Service]
ExecStart=${sq(process.execPath)} ${sq(BIN)} tray
WorkingDirectory=${ROOT}
Restart=on-failure
RestartSec=30
KillMode=process
Environment=${sq(`PATH=${process.env.PATH}`)}
${passEnv.map((k) => `Environment=${sq(`${k}=${process.env[k]}`)}`).join("\n")}

[Install]
WantedBy=default.target
`);
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    if (!start) { spawnSync("systemctl", ["--user", "enable", UNIT], { stdio: "ignore" }); return "ตั้งแล้ว: เปิดเองทุกครั้งที่ล็อกอิน (systemd user service)"; }
    await stopRunning();
    spawnSync("systemctl", ["--user", "enable", UNIT], { stdio: "ignore" });
    spawnSync("systemctl", ["--user", "restart", UNIT], { stdio: "ignore" });
    return "ติดตั้งแล้ว: systemd user service homeday-ai-worker เริ่มทำงานแล้ว (ให้รันตอนยังไม่ล็อกอินด้วย: loginctl enable-linger) • หน้าสถานะ: homeday-ai-worker open";
  }
  // no systemd (some containers, WSL, older desktops): the desktop session starts it at sign-in
  mkdirSync(join(autostartPath(), ".."), { recursive: true });
  const envs = passEnv.map((k) => `${k}=${String(process.env[k]).replace(/\s/g, "")}`).join(" ");
  writeFileSync(autostartPath(), `[Desktop Entry]\nType=Application\nName=${TASK}\nExec=${envs ? `env ${envs} ` : ""}${q(process.execPath)} ${q(BIN)} tray\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`);
  if (!start) return "ตั้งแล้ว: เปิดเองเมื่อล็อกอินหน้าจอ (XDG autostart)";
  await stopRunning();
  startDetached();
  return "ติดตั้งแล้ว: เปิดเองเมื่อล็อกอินหน้าจอ (ไม่มี systemd: ใช้ XDG autostart) และเริ่มทำงานแล้ว • หน้าสถานะ: homeday-ai-worker open";
}

/**
 * Stops starting it at sign-in. stop: also end the running worker. A worker removing itself (the status page)
 * passes stop: false and exits on its own: ending its own service would end it before it is done.
 */
export async function uninstall({ stop = true } = {}) {
  if (process.platform === "win32") {
    powershell(`${stop ? `Stop-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue; ` : ""}Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false -ErrorAction SilentlyContinue`);
    rmSync(startMenu(), { force: true });
  } else if (process.platform === "darwin") {
    if (stop) spawnSync("launchctl", ["bootout", `gui/${uid()}/${AGENT}`], { stdio: "ignore" });
    rmSync(plistPath(), { force: true });
  } else {
    if (existsSync(unitPath())) {
      spawnSync("systemctl", ["--user", "disable", ...(stop ? ["--now"] : []), UNIT], { stdio: "ignore" });
      rmSync(unitPath(), { force: true });
      spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    }
    rmSync(autostartPath(), { force: true });
  }
  if (stop) await stopRunning();
  return "เอาออกแล้ว: worker จะไม่เปิดเองอีก (การเชื่อมต่อยังเก็บไว้ ติดตั้งใหม่เมื่อไรก็ใช้ต่อได้)";
}

/** The service manager's own copy of a worker that is ending itself for good (uninstall from the status page). */
export function forgetService() {
  if (process.platform === "darwin") spawn("launchctl", ["bootout", `gui/${uid()}/${AGENT}`], { detached: true, stdio: "ignore" }).unref();
  else if (process.platform === "linux" && systemdUser()) spawn("systemctl", ["--user", "stop", UNIT], { detached: true, stdio: "ignore" }).unref();
}

/** Removes the status-page entries (Start menu on Windows is removed with the task). */
export function removeOpener() {
  rmSync(macApp(), { recursive: true, force: true });
  rmSync(menuEntry(), { force: true });
}

/** Whether it is set to start at sign-in. */
export function installed() {
  if (process.platform === "win32") {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `if (Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue) { 'yes' }`], { encoding: "utf8" });
    return (r.stdout || "").includes("yes");
  }
  if (process.platform === "darwin") return existsSync(plistPath());
  return existsSync(unitPath()) || existsSync(autostartPath());
}

/** After an update: start again the same way it was started. */
export const registered = installed;
