'use strict';

// 独立应用窗口：用系统自带的 Chromium 内核浏览器以应用窗口模式打开独立面板 默认窗口大小显示并置顶悬浮。
// 不依赖调试端口 不改官方客户端 窗口加载的仍是守护进程提供的同一份面板页面。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  resolveNativeLauncher,
  buildNativeProcessQuery,
  parseCimProcessResultDetailed,
  sameWindowsPath,
} = require('./windows-process-boundary.js');

const WINDOW_PROFILE_DIR_NAME = 'wdd-panel-window';
const WINDOW_WIDTH = 760;
const WINDOW_HEIGHT = 700;
const NATIVE_SHELL_NAME = 'workbabby-shell';

function browserCandidates(env = process.env, platform = process.platform) {
  const list = [];
  if (env['ProgramFiles(x86)']) list.push(path.join(env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  if (env['ProgramFiles']) list.push(path.join(env['ProgramFiles'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  if (env['ProgramFiles']) list.push(path.join(env['ProgramFiles'], 'Google', 'Chrome', 'Application', 'chrome.exe'));
  if (env['ProgramFiles(x86)']) list.push(path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'));
  if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  // macOS 与 Linux 同样优先用 Chromium 应用窗口 找不到时退回系统默认浏览器。
  if (platform === 'darwin') {
    list.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'
    );
  } else if (platform === 'linux') {
    list.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
      '/usr/bin/brave-browser', '/usr/bin/vivaldi-stable',
      '/snap/bin/chromium'
    );
  }
  return list;
}

function findBrowserExecutable(candidates) {
  const list = Array.isArray(candidates) ? candidates : browserCandidates();
  for (const file of list) {
    try {
      if (file && fs.existsSync(file)) return file;
    } catch (_) {}
  }
  return '';
}

function resolveIconPath(options = {}) {
  const candidates = [];
  // 自定义图标存在数据目录，整包更新覆盖不到它，窗口/任务栏图标优先用它
  const dataDir = String(options.dataDir || '');
  const iconBase = path.basename(String(options.iconPath || 'WorkBabby.ico'));
  if (dataDir && iconBase) {
    const custom = path.join(dataDir, 'avatar-icon', iconBase);
    try {
      const buffer = fs.readFileSync(custom);
      if (require('./avatar-icon.js').isValidIco(buffer)) candidates.push(custom);
    } catch (_) {}
  }
  if (options.iconPath) candidates.push(String(options.iconPath));
  candidates.push(path.join(__dirname, 'WorkBabby.ico'));
  for (const file of candidates) {
    try {
      if (file && fs.existsSync(file)) return file;
    } catch (_) {}
  }
  return '';
}

// 面板票据：/panel 内嵌 API token，只接受启动器带过来的票据；票据文件名由 daemon 写入数据目录。
function readPanelTicket(dataDir) {
  const baseDir = String(dataDir || '');
  if (!baseDir) return '';
  try {
    return String(fs.readFileSync(path.join(baseDir, '.panel-ticket'), 'utf8')).trim();
  } catch (_) {
    return '';
  }
}

function standaloneWindowUrl(port, ticket) {
  const base = `http://127.0.0.1:${port}/panel?window=1`;
  const value = String(ticket || '').trim();
  return value ? `${base}&ticket=${encodeURIComponent(value)}` : base;
}

function standaloneWindowWmClass(profileId) {
  const id = String(profileId || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  return id ? `workbabby-${id}` : 'workbabby';
}

function buildBrowserArgs(options = {}) {
  const port = Number(options.port || 0);
  const profileDir = String(options.profileDir || '');
  const args = [
    `--app=${standaloneWindowUrl(port, options.ticket)}`,
    `--user-data-dir=${profileDir}`,
    `--window-size=${WINDOW_WIDTH},${WINDOW_HEIGHT}`,
    '--no-first-run',
    '--disable-extensions',
    '--disable-features=msEdgeSidebarV2',
  ];
  // Linux 应用窗口用独立 WM_CLASS 与桌面菜单项匹配 使任务栏显示产品图标而不是浏览器图标。
  if ((options.platform || process.platform) === 'linux') {
    args.push('--class=' + standaloneWindowWmClass(options.profileId));
  }
  return args;
}

// 窗口整理脚本：等待应用窗口出现后保持默认大小 置顶 并把窗口图标换成 WorkBabby 自己的图标；
// 脚本保持运行直到窗口关闭，避免图标句柄被回收后任务栏又变回浏览器图标。
function topmostScriptSource(iconPath, port) {
  const iconLiteral = String(iconPath || '').replace(/'/g, "''");
  // 按本次启动的完整应用地址匹配窗口 避免多个产品/测试实例共用配置目录时改错窗口
  const urlMarker = Number(port) > 0
    ? `--app=http://127.0.0.1:${Number(port)}/panel?window=1`
    : WINDOW_PROFILE_DIR_NAME;
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type @"',
    'using System; using System.Runtime.InteropServices;',
    'public class WddFloatWin { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex); }',
    '"@',
    "$iconPath = '" + iconLiteral + "'",
    '$iconHandle = [IntPtr]::Zero',
    'if ($iconPath -and (Test-Path $iconPath)) { try { $script:iconObj = New-Object System.Drawing.Icon -ArgumentList $iconPath; $iconHandle = $script:iconObj.Handle } catch {} }',
    '$deadline = (Get-Date).AddSeconds(15)',
    '$win = [IntPtr]::Zero',
    '$hits = 0',
    'while ($true) {',
    '  if ($win -ne [IntPtr]::Zero -and -not [WddFloatWin]::IsWindow($win)) { break }',
    '  if ($win -eq [IntPtr]::Zero) {',
    "    $list = Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*" + urlMarker + "*' }",
    '    $best = $null',
    '    $bestTime = $null',
    '    foreach ($p in $list) {',
    '      $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue',
    '      if ($gp -and $gp.MainWindowHandle -ne 0) {',
    '        $ct = $p.CreationDate',
    '        if ($null -eq $best -or $ct -gt $bestTime) { $best = $gp; $bestTime = $ct }',
    '      }',
    '    }',
    '    if ($best) { $win = $best.MainWindowHandle }',
    '    if ($win -eq [IntPtr]::Zero) {',
    '      if ((Get-Date) -gt $deadline) { break }',
    '      Start-Sleep -Milliseconds 400',
    '      continue',
    '    }',
    '  }',
    '  if ($hits -lt 8 -and [WddFloatWin]::IsIconic($win)) { [WddFloatWin]::ShowWindow($win, 9) | Out-Null }',
    '  $exStyle = [WddFloatWin]::GetWindowLong($win, -20)',
    '  $isTopmost = (($exStyle -band 0x8) -ne 0)',
    '  if (-not $isTopmost) {',
    '    if ($hits -lt 8 -and $iconHandle -ne [IntPtr]::Zero) {',
    '      [WddFloatWin]::SendMessage($win, 0x0080, [IntPtr]1, $iconHandle) | Out-Null',
    '      [WddFloatWin]::SendMessage($win, 0x0080, [IntPtr]0, $iconHandle) | Out-Null',
    '    }',
    '    [WddFloatWin]::SetWindowPos($win, [IntPtr](-1), 0, 0, 0, 0, 3) | Out-Null',
    '  } elseif ($hits -lt 2 -and $iconHandle -ne [IntPtr]::Zero) {',
    '    [WddFloatWin]::SendMessage($win, 0x0080, [IntPtr]1, $iconHandle) | Out-Null',
    '    [WddFloatWin]::SendMessage($win, 0x0080, [IntPtr]0, $iconHandle) | Out-Null',
    '  }',
    '  $hits++',
    '  Start-Sleep -Milliseconds 1800',
    '}',
  ].join('\n');
}

function encodePowerShellCommand(script) {
  return Buffer.from(String(script || ''), 'utf16le').toString('base64');
}

// 原生窗口壳：macOS（Cocoa + WKWebView）与 Linux（GTK3 + WebKit2GTK）随包构建的独立应用窗口壳，
// 提供与 Windows 启动器一致的双窗口悬浮机器人与面板避让；缺失或无法启动时回退浏览器应用窗口。
function nativeShellCandidates(options = {}) {
  const list = [];
  if (options.nativeShellPath) list.push(String(options.nativeShellPath));
  list.push(path.join(__dirname, NATIVE_SHELL_NAME));
  list.push(path.join(__dirname, 'native-shell', NATIVE_SHELL_NAME));
  return list;
}

function findNativeShell(options = {}) {
  if (options.nativeShell === false) return '';
  const platform = options.platform || process.platform;
  if (platform === 'win32') return '';
  for (const file of nativeShellCandidates(options)) {
    try {
      if (!file || !fs.existsSync(file)) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch (_) {}
  }
  return '';
}

function buildNativeShellArgs(options = {}) {
  const args = [
    '--profile', String(options.profileId || 'workbuddy-cn'),
    '--data-dir', String(options.dataDir || ''),
    '--port', String(Number(options.port) || 0),
  ];
  if (options.iconPath) args.push('--icon', String(options.iconPath));
  return args;
}

function openStandaloneWindow(options = {}) {
  const port = Number(options.port || 0);
  if (!port) return { ok: false, error: '缺少本地端口' };
  const baseDir = String(options.dataDir || '');
  if (!baseDir) return { ok: false, error: '缺少数据目录' };
  const profileDir = path.join(baseDir, WINDOW_PROFILE_DIR_NAME);
  const exe = findBrowserExecutable(options.browserCandidates);
  const iconPath = resolveIconPath(options);
  const ticket = readPanelTicket(baseDir);
  const url = standaloneWindowUrl(port, ticket);
  const nativeShell = findNativeShell(options);
  if (nativeShell) {
    const args = buildNativeShellArgs({ profileId: options.profileId, dataDir: baseDir, port, iconPath });
    if (options.dryRun) return { ok: true, native: true, executable: nativeShell, args, url };
    try {
      // 启动器脚本很快退出：原生壳以独立进程存活到用户关闭窗口，失败时回退浏览器应用窗口。
      const child = spawn(nativeShell, args, { detached: true, stdio: 'ignore' });
      let fallbacked = false;
      const fallbackToBrowser = () => {
        if (fallbacked) return null;
        fallbacked = true;
        // 原生壳损坏、架构不匹配、缺少系统库或启动参数失败时自动回退浏览器应用窗口
        try {
          return launchBrowserStandaloneWindow({ port, baseDir, profileDir, profileId: options.profileId, url, iconPath, exe, browserCandidates: options.browserCandidates });
        } catch (_) {
          return null;
        }
      };
      child.on('error', () => { fallbackToBrowser(); });
      child.on('exit', (code) => {
        // 正常关闭退出码为 0；spawn 成功后非零退出同样视为启动失败 只回退一次
        if (typeof code === 'number' && code !== 0) fallbackToBrowser();
      });
      child.unref();
      if (!child.pid) {
        const fallbackResult = fallbackToBrowser();
        if (fallbackResult) return fallbackResult;
      }
      return { ok: true, native: true, executable: nativeShell, url };
    } catch (_) {}
  }
  return launchBrowserStandaloneWindow({ port, baseDir, profileDir, profileId: options.profileId, url, iconPath, exe, browserCandidates: options.browserCandidates });
}

function launchBrowserStandaloneWindow(options = {}) {
  const { port, baseDir, profileDir, url, iconPath } = options;
  const exe = options.exe !== undefined ? options.exe : findBrowserExecutable(options.browserCandidates);
  const ticket = options.ticket !== undefined ? options.ticket : readPanelTicket(baseDir);
  if (!exe) {
    // 没有 Chromium 内核浏览器时退回系统默认浏览器打开独立面板
    try {
      if (process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
      }
      return { ok: true, fallback: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || '打开窗口失败' };
    }
  }
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch (_) {}
  try {
    const child = spawn(exe, buildBrowserArgs({ port, profileDir, profileId: options.profileId, ticket }), { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
  } catch (e) {
    return { ok: false, error: (e && e.message) || '启动浏览器窗口失败' };
  }
  if (process.platform === 'win32') {
    try {
      const encoded = encodePowerShellCommand(topmostScriptSource(iconPath, port));
      // 不能用 detached：Windows 上分离会话里 PowerShell 会直接退出，导致置顶与图标脚本不生效
      const helper = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { stdio: 'ignore', windowsHide: true });
      helper.on('error', () => {});
    } catch (_) {}
  }
  return { ok: true, executable: exe, url, iconPath };
}

// 独立面板版本握手与旧窗口自愈：
// 1) 页面轮询 /panel/theme 时服务端带回 daemon 版本，页面脚本发现版本变化自行 reload；
// 2) 旧版页面（不认识版本字段）在 daemon 重启后仍会继续轮询主题。此时守护进程发现
//    「本进程启动后还没提供过 /panel 页面，却已有页面在轮询主题」，说明是上一个
//    守护进程留下的旧窗口（旧版更新脚本没停掉原生启动器，新启动器被单实例互斥量拦下）。
//    由守护进程按精确路径校验并结束该原生启动器，再拉起新的启动器窗口加载新版面板。
function isStandalonePanelReferer(referer) {
  try {
    const url = new URL(String(referer || ''));
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return false;
    return url.pathname === '/panel' || url.pathname === '/panel/';
  } catch (_) {
    return false;
  }
}

// 面板页 fetch('/panel/theme') 由浏览器/WebView 发出：必带 Sec-Fetch-* 头；
// 原生标题栏（Go http.Client）与其它本机脚本不发这些头。面板响应带 Referrer-Policy
// no-referrer 不会发 Referer，所以用 Sec-Fetch-* 区分页面轮询与标题栏轮询。
function isStandalonePanelFetchHeaders(headers) {
  if (!headers || typeof headers !== 'object') return false;
  const site = String(headers['sec-fetch-site'] || headers['Sec-Fetch-Site'] || '').toLowerCase();
  const dest = String(headers['sec-fetch-dest'] || headers['Sec-Fetch-Dest'] || '').toLowerCase();
  if (site !== 'same-origin' || dest !== 'empty') return false;
  const referer = String(headers.referer || headers.Referer || '');
  return !referer || isStandalonePanelReferer(referer);
}

function createStandalonePanelRecovery(options = {}) {
  const platform = options.platform || process.platform;
  const appDir = String(options.appDir || '');
  const profileId = String(options.profileId || 'workbuddy-cn');
  const log = typeof options.log === 'function' ? options.log : () => {};
  const spawnFn = options.spawn || spawn;
  // 仅保留测试显式注入 options.spawnSync 的旧兼容；真实默认路径始终异步 spawn，
  // 绝不从事件循环同步枚举 PowerShell 进程。
  const spawnSyncFn = typeof options.spawnSync === 'function' ? options.spawnSync : null;
  const queryTimeoutMs = Number.isFinite(options.queryTimeoutMs) ? options.queryTimeoutMs : 10000;
  const killFn = options.kill || ((pid, signal) => process.kill(pid, signal));
  const existsSyncFn = options.existsSync || fs.existsSync;
  const helperPath = String(options.helperPath || path.join(__dirname, 'windows-process-boundary.ps1'));
  const resolveLauncher = typeof options.resolveLauncher === 'function' ? options.resolveLauncher : resolveNativeLauncher;
  const delayMs = Number.isFinite(options.delayMs) ? options.delayMs : 1200;
  const waitStepMs = Number.isFinite(options.waitStepMs) ? options.waitStepMs : 150;
  const waitLimitMs = Number.isFinite(options.waitLimitMs) ? options.waitLimitMs : 5000;
  const setTimer = typeof options.setTimeout === 'function' ? options.setTimeout : setTimeout;
  const clearTimer = typeof options.clearTimeout === 'function' ? options.clearTimeout : clearTimeout;
  const sleep = typeof options.sleep === 'function' ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let documentServed = false;
  let attempted = false;
  let timer = null;

  function markDocumentServed() {
    documentServed = true;
    if (timer) {
      try { clearTimer(timer); } catch (_) {}
      timer = null;
    }
  }

  function pidAlive(pid) {
    try {
      killFn(pid, 0);
      return true;
    } catch (error) {
      return !!(error && error.code === 'EPERM');
    }
  }

  function spawnCollect(command, args, spawnOptions) {
    return new Promise((resolve) => {
      let settled = false;
      let child = null;
      let timer = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        resolve(result);
      };
      const chunks = { stdout: [], stderr: [] };
      const collect = (bucket) => (chunk) => {
        bucket.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
      };
      const partial = () => ({ stdout: chunks.stdout.join(''), stderr: chunks.stderr.join('') });
      try {
        child = spawnFn(command, args, {
          windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: spawnOptions.timeoutMs,
        });
      } catch (error) {
        finish({ status: null, stdout: '', stderr: '', error });
        return;
      }
      if (!child || typeof child.on !== 'function') {
        finish({ status: null, stdout: '', stderr: '', error: new Error('进程枚举未能启动 PowerShell') });
        return;
      }
      if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', collect(chunks.stdout));
      if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', collect(chunks.stderr));
      child.on('error', (error) => finish(Object.assign({ status: null, error }, partial())));
      child.on('close', (code, signal) => {
        if (code === null && signal) {
          finish(Object.assign({ status: null, error: new Error('PowerShell 进程枚举被信号终止: ' + signal) }, partial()));
          return;
        }
        finish(Object.assign({ status: code }, partial()));
      });
      if (spawnOptions.timeoutMs > 0) {
        timer = setTimeout(() => {
          try { if (typeof child.kill === 'function') child.kill('SIGKILL'); } catch (_) {}
          finish(Object.assign({ status: null, error: new Error('PowerShell 进程枚举超时') }, partial()));
        }, spawnOptions.timeoutMs);
      }
    });
  }

  async function listLauncherPids(launcherPath) {
    const name = path.win32.basename(String(launcherPath || '')).replace(/'/g, "''");
    if (!name) return null;
    let command;
    try {
      command = buildNativeProcessQuery(helperPath,
        `Get-CimInstance Win32_Process -Filter "Name = '${name}'" -ErrorAction Stop`);
    } catch (_) {
      return null;
    }
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command];
    let result;
    try {
      result = spawnSyncFn
        ? spawnSyncFn('powershell', args, { encoding: 'utf8', timeout: queryTimeoutMs, windowsHide: true })
        : await spawnCollect('powershell', args, { timeoutMs: queryTimeoutMs });
    } catch (_) {
      return null;
    }
    const enumeration = parseCimProcessResultDetailed(result, {
      requireCommandLine: true,
      requireCurrentOwner: true,
      requireNativeArguments: true,
      allowTransientNotFound: true,
    });
    if (!enumeration || enumeration.complete !== true) return null;
    const pids = [];
    for (const item of enumeration.processes || []) {
      if (!item || !item.ExecutablePath) continue;
      if (!sameWindowsPath(item.ExecutablePath, launcherPath)) continue;
      if (Number.isSafeInteger(item.ProcessId) && item.ProcessId > 0 && !pids.includes(item.ProcessId)) pids.push(item.ProcessId);
    }
    return pids;
  }

  async function recoverNow() {
    if (platform !== 'win32' || documentServed || attempted) return false;
    attempted = true;
    let launcherPath = '';
    try { launcherPath = String(resolveLauncher(appDir, profileId) || ''); } catch (_) { launcherPath = ''; }
    if (!launcherPath || !existsSyncFn(launcherPath)) return false;
    const pids = await listLauncherPids(launcherPath);
    if (pids === null) {
      log('检测到旧面板窗口但无法确认原生启动器进程 跳过重建');
      return false;
    }
    if (!pids.length) return false;
    log('检测到旧版本面板窗口 重启原生启动器 pid=' + pids.join(','));
    for (const pid of pids) {
      try { killFn(pid, 'SIGTERM'); } catch (_) {}
    }
    const deadline = Date.now() + waitLimitMs;
    while (pids.some(pidAlive) && Date.now() < deadline) {
      await sleep(waitStepMs);
    }
    if (pids.some(pidAlive)) {
      log('旧原生启动器未能结束 放弃重建');
      return false;
    }
    try {
      const env = Object.assign({}, process.env);
      delete env.WBSWITCH_NATIVE_LAUNCHER;
      delete env.WBSWITCH_NATIVE_HANDOFF;
      delete env.WBSWITCH_NATIVE_WINDOW;
      const child = spawnFn(launcherPath, [], {
        cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: false, env,
      });
      if (child && typeof child.unref === 'function') child.unref();
      log('已重新拉起原生启动器加载新版面板');
      return true;
    } catch (error) {
      log('重新拉起原生启动器失败: ' + ((error && error.message) || error));
      return false;
    }
  }

  function scheduleIfOrphan(request) {
    if (platform !== 'win32' || documentServed || attempted || timer) return false;
    const req = request || {};
    const fromPanelPage = req.headers
      ? isStandalonePanelFetchHeaders(req.headers)
      : isStandalonePanelReferer(req.referer);
    if (!fromPanelPage) return false;
    timer = setTimer(function () {
      timer = null;
      recoverNow().catch(function (error) {
        log('旧面板窗口自愈失败: ' + ((error && error.message) || error));
      });
    }, delayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return true;
  }

  return {
    markDocumentServed,
    scheduleIfOrphan,
    recoverNow,
    isAttempted: () => attempted,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const readArg = (name) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : '';
  };
  const result = openStandaloneWindow({
    port: Number(readArg('--port') || 0),
    dataDir: readArg('--data-dir'),
    iconPath: readArg('--icon') || undefined,
    profileId: readArg('--profile') || undefined,
  });
  if (!result.ok) {
    console.error(result.error || '打开独立应用窗口失败');
    process.exit(1);
  }
}

module.exports = {
  WINDOW_PROFILE_DIR_NAME,
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  browserCandidates,
  findBrowserExecutable,
  resolveIconPath,
  readPanelTicket,
  standaloneWindowUrl,
  standaloneWindowWmClass,
  buildBrowserArgs,
  topmostScriptSource,
  encodePowerShellCommand,
  NATIVE_SHELL_NAME,
  nativeShellCandidates,
  findNativeShell,
  buildNativeShellArgs,
  openStandaloneWindow,
  launchBrowserStandaloneWindow,
  isStandalonePanelReferer,
  isStandalonePanelFetchHeaders,
  createStandalonePanelRecovery,
};
