import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BIN, HOME, ROOT, ensureHome } from "./paths.mjs";
import { holder } from "./instance.mjs";

/*
 * Start the worker by itself at every sign-in: a Task Scheduler task on Windows (with its icon by the clock, and a
 * Start menu entry to open it again after "Quit"), a LaunchAgent on macOS, a systemd user service on Linux.
 */
const TASK = "Homeday AI Worker";
const AGENT = "th.co.homeday.ai-worker";

function powershell(script) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8" });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `PowerShell exit ${r.status}`);
  return r.stdout.trim();
}

/** Ends the worker running now: the pid it gives itself (a lock file's pid may belong to another program by now). */
async function stopRunning() {
  const pid = (await holder())?.pid;
  if (!pid || pid === process.pid) return;
  try { process.kill(pid); } catch { return; /* gone, or another user's */ }
  for (let i = 0; i < 20 && (await holder()); i++) await new Promise((r) => setTimeout(r, 250));
}

const passEnv = ["HOMEDAY_AI_WORKER_CONCURRENCY", "CLAUDE_BIN", "CODEX_BIN", "HOMEDAY_AI_WORKER_HOME"].filter((k) => process.env[k]);

const startMenu = () => join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", `${TASK}.lnk`);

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
  if (process.platform === "darwin") {
    const dir = join(homedir(), "Library", "LaunchAgents");
    mkdirSync(dir, { recursive: true });
    const plist = join(dir, `${AGENT}.plist`);
    const envXml = passEnv.map((k) => `<key>${k}</key><string>${process.env[k]}</string>`).join("");
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${AGENT}</string>
<key>ProgramArguments</key><array><string>${process.execPath}</string><string>${BIN}</string><string>tray</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${process.env.PATH}</string>${envXml}</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${join(HOME, "launchd.out")}</string><key>StandardErrorPath</key><string>${join(HOME, "launchd.err")}</string>
</dict></plist>
`);
    spawnSync("launchctl", ["unload", plist]);
    await stopRunning();
    spawnSync("launchctl", ["load", "-w", plist]);
    return `ติดตั้งแล้ว: LaunchAgent ${AGENT} เปิดเองทุกครั้งที่ล็อกอิน macOS`;
  }
  const dir = join(homedir(), ".config", "systemd", "user");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "homeday-ai-worker.service"), `[Unit]
Description=Homeday AI Worker

[Service]
ExecStart=${process.execPath} ${BIN} tray
Restart=always
RestartSec=30
Environment=PATH=${process.env.PATH}
${passEnv.map((k) => `Environment=${k}=${process.env[k]}`).join("\n")}

[Install]
WantedBy=default.target
`);
  spawnSync("systemctl", ["--user", "daemon-reload"]);
  await stopRunning();
  spawnSync("systemctl", ["--user", "enable", "--now", "homeday-ai-worker.service"]);
  return "ติดตั้งแล้ว: systemd user service homeday-ai-worker (ถ้าต้องการให้รันตอนยังไม่ล็อกอิน: loginctl enable-linger)";
}

export async function uninstall({ stop = true } = {}) {
  if (process.platform === "win32") {
    powershell(`${stop ? `Stop-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue; ` : ""}Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false -ErrorAction SilentlyContinue`);
    rmSync(startMenu(), { force: true });
  } else if (process.platform === "darwin") {
    const plist = join(homedir(), "Library", "LaunchAgents", `${AGENT}.plist`);
    spawnSync("launchctl", ["unload", plist]);
    rmSync(plist, { force: true });
  } else {
    spawnSync("systemctl", ["--user", "disable", "--now", "homeday-ai-worker.service"]);
    rmSync(join(homedir(), ".config", "systemd", "user", "homeday-ai-worker.service"), { force: true });
  }
  if (stop) await stopRunning();
  return "เอาออกแล้ว: worker จะไม่เปิดเองอีก (การเชื่อมต่อยังเก็บไว้ ติดตั้งใหม่เมื่อไรก็ใช้ต่อได้)";
}

/** Whether it is set to start at sign-in, on every platform (after an update: start again the same way). */
export function registered() {
  if (process.platform === "win32") return installed();
  if (process.platform === "darwin") return existsSync(join(homedir(), "Library", "LaunchAgents", `${AGENT}.plist`));
  return existsSync(join(homedir(), ".config", "systemd", "user", "homeday-ai-worker.service"));
}

export function installed() {
  if (process.platform === "win32") {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `if (Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue) { 'yes' }`], { encoding: "utf8" });
    return (r.stdout || "").includes("yes");
  }
  return null;
}
