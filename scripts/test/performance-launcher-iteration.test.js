'use strict';

// 启动器与启动路径性能迭代守卫：残留迹象门控等待、分层按需客户端发现、
// 端口发现短超时/状态复用/token 指纹缓存、启动期装饰 PowerShell 退避与串行存储预热。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const launcher = read('win-launcher.js');
const storageSource = read('storage-usage.js');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, '缺少起点 ' + startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, '缺少终点 ' + endMarker);
  return source.slice(start, end);
}

test('宿主已在运行时做有界等待确认仍在运行才复用，残留迹象拉长等待', () => {
  const host = sliceBetween(launcher, 'async function ensureHostClientForStandalone()', 'function spawnHostClientInBackground()');
  const waitAt = host.indexOf('waitForNativeWorkBuddyGone(8000)');
  assert.ok(waitAt > 0, '残留场景仍保持有界等待 8000ms');
  const guardAt = host.indexOf('hostRestartResidueActive()');
  assert.ok(guardAt > 0 && guardAt < waitAt, '残留迹象决定是否拉长等待窗口');
  assert.ok(host.includes('waitForNativeWorkBuddyGone(2500)'), '普通宿主运行也做 2.5 秒有界等待 避免把正在退出的宿主当运行中');
  assert.ok(host.includes('宿主进程仍在运行 直接复用') || host.includes('直接复用'), '等待确认仍在运行后才复用');
  assert.ok(host.indexOf('nativeWorkBuddyRunning()', waitAt) > waitAt, '等待后重新检测宿主状态');
  const skipAt = host.indexOf('已在运行 无需重复启动');
  assert.ok(skipAt > host.indexOf('nativeWorkBuddyRunning()', waitAt), '失败关闭的跳过日志仍位于等待重检之后');
  assert.ok(host.indexOf('launchWorkBuddyHost(wb)') > waitAt, '旧宿主退出后仍可重试启动');

  const residue = sliceBetween(launcher, 'function hostRestartResidueActive()', 'function launchWorkBuddyHost(wb)');
  assert.ok(residue.includes('isMaintenanceActive(DATA_DIR, { profile: PROFILE.id })'), '维护锁生效视为残留');
  assert.ok(residue.includes('readHostRestartHoldActive()'), '宿主重启占位视为残留');
  assert.ok(residue.includes('updateApplyLogPath(DATA_DIR)') && residue.includes('age < 120000'), '刚完成更新/回滚应用视为残留');
  const hold = sliceBetween(launcher, 'function readHostRestartHoldActive()', 'function hostRestartResidueActive()');
  assert.ok(hold.includes("path.join(DATA_DIR, 'host-restart.json')") && hold.includes('10 * 60 * 1000'), 'host-restart.json 占位需按有效期校验');
  const waitFn = sliceBetween(launcher, 'async function waitForNativeWorkBuddyGone(timeoutMs)', 'async function stopNativeWorkBuddy()');
  assert.ok(waitFn.includes('await sleep(250);'), '残留等待轮询间隔缩短为 250ms');
  assert.ok(!waitFn.includes('await sleep(500);'));
});

test('客户端发现分层按需执行并命中立即返回，盘符扫描缩小范围并缓存', () => {
  const fn = sliceBetween(launcher, 'function findWorkBuddyNative()', 'async function stopVerifiedLegacyManagedLifecycle');
  const explicitAt = fn.indexOf("add(process.env.WBSWITCH_WORKBUDDY_BIN, 'explicit')");
  const appPathAt = fn.indexOf("add(PROFILE.appPath, 'explicit')");
  const helperAt = fn.indexOf("runNativeHelper(['--list-workbuddy'");
  const firstPickAt = fn.indexOf('pickNewCandidates()');
  assert.ok(explicitAt > 0 && appPathAt > 0 && helperAt > 0);
  assert.ok(explicitAt < helperAt, '显式环境变量路径优先于原生进程枚举');
  assert.ok(helperAt < appPathAt, '运行中的安装优先于默认 appPath 避免拉起另一安装');
  assert.ok(firstPickAt > explicitAt && firstPickAt < helperAt, '显式命中立即返回，不启动 helper/PowerShell');
  const regAt = fn.indexOf('regAppPathCandidates(appPathNames)');
  const psAppAt = fn.indexOf("'App Paths'");
  const uninstallAt = fn.indexOf("'卸载注册表'");
  const driveAt = fn.indexOf('scanDriveRootsForClient');
  const deepAt = fn.indexOf("'安装目录扫描'");
  assert.ok(regAt > helperAt && regAt < psAppAt, '先用 reg.exe 命中即止，未命中再启动 PowerShell App Paths');
  assert.ok(psAppAt < uninstallAt && uninstallAt < driveAt && driveAt < deepAt, '注册表/便携/递归扫描按需逐层执行');
  assert.ok(!fn.includes('Get-PSDrive'), '不再为盘符根额外启动 PowerShell');
  assert.ok((fn.match(/if \(hit\) return hit;/g) || []).length >= 6, '每一层探测后命中立即返回');
  assert.ok(launcher.includes('function filesystemDriveRoots()'));
  const scanFn = sliceBetween(launcher, 'function scanDriveRootsForClient(names)', '// 通过 CIM 查询');
  assert.ok(scanFn.includes('DRIVE_SCAN_SKIP_DIRS') && scanFn.includes('DRIVE_SCAN_MEMO_TTL_MS'), '盘符扫描跳过系统目录并按 TTL 缓存');
  assert.ok(launcher.includes("'system volume information'"), '系统一级目录不参与扫描');

  const legacy = sliceBetween(launcher, 'function findWorkBuddy()', '// ---------- 1. 确保 daemon 运行 ----------');
  assert.ok(legacy.includes("if (process.env.WBSWITCH_WORKBUDDY_BIN && !envBin)"), '保留显式路径校验');
  assert.ok(legacy.includes('if (appPathBin) return (wbBinaryCache = appPathBin);'), '默认安装路径命中即返回');
  assert.ok(legacy.includes('selected = pickDiscovered();'));
  assert.ok(legacy.indexOf('selected = pickDiscovered();') < legacy.indexOf("'安装目录扫描'"), '注册表/常见目录命中后不进入递归扫描');
  assert.ok(!legacy.includes('Get-PSDrive'));
});

test('端口发现短超时、端口文件不重复写、token 指纹缓存且 ensureDaemonNative 复用 status', () => {
  const timeoutMatch = launcher.match(/const UI_PORT_DISCOVERY_TIMEOUT_MS = (\d+);/);
  assert.ok(timeoutMatch, '缺少端口发现超时常量');
  const timeoutMs = Number(timeoutMatch[1]);
  assert.ok(timeoutMs >= 800 && timeoutMs <= 2000, '端口发现超时应为 0.8-2 秒，实际 ' + timeoutMs);
  const configure = sliceBetween(launcher, 'async function configureUiPort()', 'function relaunchWithDesktopShell');
  const probe = sliceBetween(launcher, 'async function fetchDaemonStatusOnPort(port)', 'async function configureUiPort()');
  assert.ok(probe.includes('timeoutMs: UI_PORT_DISCOVERY_TIMEOUT_MS'), '端口探测使用短超时');
  assert.ok(configure.includes('fetchDaemonStatusOnPort(port)'), 'configureUiPort 通过统一探测函数使用短超时');
  assert.ok(configure.includes('isLocalPortAvailable(port)') && configure.includes('profileUiPortCandidates'), '保留候选端口回退与可绑定检查');
  assert.ok(configure.includes('discoveredDaemonStatus = status;') && configure.includes('discoveredDaemonStatusPort = port;'), '缓存刚取得的 daemon status');
  assert.ok(configure.includes('if (persistedPort === port) persistedUiPortMemo = port;'), '持久化端口一致时不重复写文件');
  const httpFn = sliceBetween(launcher, 'function httpGet(port, p, headers = {}, options = {})', 'function strictPowerShellLines');
  assert.ok(httpFn.includes('options.timeoutMs') && httpFn.includes('HTTP_GET_TIMEOUT_MS'), 'httpGet 支持按调用覆盖超时');
  const writeFn = sliceBetween(launcher, 'function writeUiPortFile(port)', 'function useUiPort(port)');
  assert.ok(writeFn.includes('if (persistedUiPortMemo === port) return;'));
  const tokenFn = sliceBetween(launcher, 'function readApiToken()', 'function localApiHeaders()');
  assert.ok(tokenFn.includes('fs.statSync(API_TOKEN_FILE)') && tokenFn.includes('apiTokenMemo.key === key'), 'token 按 mtime+size 指纹缓存');
  assert.ok(launcher.includes('if (apiHeadersMemo.token === token) return apiHeadersMemo.headers;'), '本地 API 头随 token 缓存');
  const daemonNative = sliceBetween(launcher, 'async function ensureDaemonNative(nodeBin)', 'function nativeLaunchFailed');
  const reuseAt = daemonNative.indexOf('discoveredDaemonStatus && discoveredDaemonStatusPort === UI_PORT');
  const readAt = daemonNative.indexOf('if (!status) status = await readStatus();');
  assert.ok(reuseAt > 0 && readAt > reuseAt, 'ensureDaemonNative 优先复用 configureUiPort 的 status');
  assert.ok(daemonNative.includes('discoveredDaemonStatus = null;'), '复用后清理缓存避免陈旧状态');
});

test('启动期装饰 PowerShell 在原生托盘模式跳过，后台宿主延迟启动并跳过权限探测', () => {
  const tray = sliceBetween(launcher, 'function nativeTrayAvailable()', 'function showWindowsNotification');
  assert.ok(tray.includes("process.env.WBSWITCH_NATIVE_WINDOW === '1'"));
  const notify = sliceBetween(launcher, 'function notifyFirstWorkBuddyDiscovery()', 'function findWorkBuddyNative()');
  assert.ok(notify.includes('if (nativeTrayAvailable()) return;'), '原生托盘可用时跳过首次启动气泡');
  const daemonNative = sliceBetween(launcher, 'async function ensureDaemonNative(nodeBin)', 'function nativeLaunchFailed');
  assert.ok((daemonNative.match(/if \(!nativeTrayAvailable\(\)\) \{/g) || []).length >= 2, '启动/重启提示气泡在原生托盘模式跳过');
  assert.ok(daemonNative.includes('后台服务仍在启动'), '超过等待阈值仍保留进度提示');

  const spawnFn = sliceBetween(launcher, 'const HOST_CLIENT_START_DELAY_MS = 1200;', 'function hasElevatedSessionConsent()');
  assert.ok(spawnFn.includes("'--standalone-host-only'") && spawnFn.includes("'--host-delay-ms'"), '后台宿主进程携带延迟参数');
  assert.ok(spawnFn.includes('readHostStartDelayMs()') && spawnFn.includes('Math.min(value, 5000)'), '延迟参数有上限保护');
  assert.ok(spawnFn.includes("WBSWITCH_STANDALONE_HOST_ONLY: '1'"), '内部后台宿主子进程携带环境标记');
  const top = sliceBetween(launcher, "let WINDOWS_PRIVILEGE = 'standard';", "const { captureMessage");
  assert.ok(top.includes('INTERNAL_HOST_ONLY_CHILD') && top.includes("process.env.WBSWITCH_STANDALONE_HOST_ONLY === '1'") && top.includes("!process.argv.includes('--discover')"), '仅内部拉起的后台宿主进程跳过模块加载期权限探测');
  const entry = sliceBetween(launcher, "if (require.main === module && process.argv.includes('--standalone-host-only'))", "} else if (require.main === module && process.argv.includes('--discover'))");
  assert.ok(entry.includes('const delayMs = readHostStartDelayMs();') && entry.includes('await sleep(delayMs);'), '后台宿主探测延迟执行');
  assert.ok(entry.indexOf('await sleep(delayMs);') < entry.indexOf('await ensureHostClientForStandalone();'), '延迟早于宿主探测/启动');
});

test('独立窗口置顶脚本放慢轮询并在已置顶时跳过重复 SetWindowPos 与图标重发', () => {
  const standaloneWindow = require('../standalone-window.js');
  const script = standaloneWindow.topmostScriptSource("C:\\tmp\\O'Brien\\WorkBabby.ico", 47832);
  assert.ok(script.includes('GetWindowLong($win, -20)') && script.includes('0x8'), '读取 GWL_EXSTYLE 判断 WS_EX_TOPMOST');
  assert.ok(script.includes('if (-not $isTopmost) {'), '已置顶时跳过重复置顶');
  assert.ok(script.indexOf('if (-not $isTopmost) {') < script.indexOf('SetWindowPos($win, [IntPtr](-1)'), 'SetWindowPos 仅在未置顶时调用');
  assert.ok(script.includes('Start-Sleep -Milliseconds 1800'), '轮询间隔放慢到 1.8s');
  assert.ok(!script.includes('Start-Sleep -Milliseconds 1200'));
  assert.ok(script.includes('SendMessage($win, 0x0080') && script.includes('IsIconic($win)') && script.includes('ShowWindow($win, 9)'));
  assert.ok(script.includes('IsWindow($win)') && script.includes('--app=http://127.0.0.1:47832/panel?window=1'));
});

test('存储预热串行执行并复用内存客户端数据缓存，warm 可重复安全调用', async (t) => {
  assert.ok(storageSource.includes('const clientDataCacheMemory = { roots: null };'));
  assert.ok(storageSource.includes("clientDataCacheMemory.roots = readClientDataCache(dataDir, profile) || {};"));
  assert.ok(storageSource.includes('let warmActive = false;') && storageSource.includes('warmChain = staleKeys.reduce('));
  assert.ok(storageSource.includes('const staleKeys = categoryKeys.filter('), '只预热缺失或过期的分类');
  const storageUsage = require('../storage-usage.js');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-perf-storage-'));
  const clientRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-perf-client-'));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(clientRoot, { recursive: true, force: true }); } catch (_) {}
  });
  fs.writeFileSync(path.join(dataDir, 'daemon.log'), 'x');
  fs.writeFileSync(path.join(dataDir, 'daemon.log.1'), '12345');
  fs.mkdirSync(path.join(clientRoot, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(clientRoot, 'projects', 'a.jsonl'), 'hello');
  const profile = { id: 'workbuddy-cn', kind: 'workbuddy', dataRoot: clientRoot };
  const service = storageUsage.createStorageUsageService({
    dataDir, profile, platform: 'win32', sharedDataDir: dataDir, systemTempDir: dataDir,
  });
  service.warm();
  const cacheFile = path.join(dataDir, 'storage-usage-cache.json');
  const deadline = Date.now() + 15000;
  let overview = service.getOverview({});
  while ((overview.refreshing || !fs.existsSync(cacheFile)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    overview = service.getOverview({});
  }
  assert.equal(fs.existsSync(cacheFile), true, '串行预热最终写出存储缓存');
  assert.equal(overview.refreshing, false, '预热完成后 overview 不再处于刷新中');
  // 缓存新鲜时 warm 是空操作，不会重启扫描。
  service.warm();
  assert.equal(service.getOverview({}).refreshing, false);
  const firstBody = fs.readFileSync(cacheFile, 'utf8');
  await service.refresh('clientData');
  assert.ok(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).categories.clientData);
  assert.ok(firstBody.length > 0);
});

test('启动器端口发现等待被占用的原 daemon 端口，不因一次慢响应改选空闲端口', () => {
  const fn = sliceBetween(launcher, 'async function configureUiPort()', 'function relaunchWithDesktopShell(');
  assert.ok(fn.includes('daemonLockPidAlive()'), '先确认 daemon 锁进程存活才认定为自家 daemon');
  assert.ok(fn.includes('UI_PORT_BUSY_GRACE_MS'), '被占用时在原端口上等待宽限期');
  assert.ok(fn.includes("log('沿用已占用的 daemon UI 端口: ' + persistedPort)"), '宽限期满仍占用时沿用原端口');
  const waitAt = fn.indexOf('UI_PORT_BUSY_GRACE_MS');
  const fallbackAt = fn.indexOf("(port === DEFAULT_UI_PORT ? '选择默认' : '选择备用')");
  assert.ok(waitAt > 0 && waitAt < fallbackAt, '先等待原端口就绪 再考虑改选其他空闲端口');
  assert.ok(fn.lastIndexOf('return useUiPort(persistedPort)') > waitAt, '沿用原端口发生在等待之后');
  const lockFn = sliceBetween(launcher, 'function daemonLockPidAlive()', 'async function fetchDaemonStatusOnPort(');
  assert.ok(lockFn.includes("'.daemon.lock'") && lockFn.includes('process.kill(pid, 0)'), '通过 daemon 单实例锁判断进程是否存活');
  assert.ok(lockFn.includes("error.code === 'EPERM'"), 'EPERM 视为进程仍存活');
});

test('启动器内部清理后台生命周期时保留自身启动器进程', () => {
  const fn = sliceBetween(launcher, 'function stopNativeLifecycle()', 'function isUpdateMaintenanceActive(');
  assert.ok(fn.includes("'--stop-lifecycle', '--keep-launcher'"), '传 --keep-launcher 防止清理时结束正在运行的启动器');
  const go = read('windows-native/main.go');
  assert.ok(go.includes('hasArgument("--keep-launcher")'), '原生 helper 解析 --keep-launcher');
  const stop = sliceBetween(go, 'func stopLifecycle(', '// profileUiPorts returns');
  const keepAt = stop.indexOf('if keepLauncher {');
  const launcherAt = stop.indexOf('stopInstalledLauncher(profile, appDir');
  assert.ok(keepAt > 0 && launcherAt > keepAt, '保留启动器时跳过停止安装目录启动器');
  assert.ok(stop.includes('keepLauncher bool'), 'stopLifecycle 接收保留启动器开关');
});
