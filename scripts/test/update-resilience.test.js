'use strict';

// 更新健壮性回归：二次更新提示、后台兜底终态、跨平台安装/回滚与窗口重建、
// 摘要 fail-closed、资产归属校验、便携/卸载残留清理。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const daemon = read('daemon.js');
const inject = read('inject.js');
const applyPs1 = read('apply-update.ps1');
const applyMac = read('apply-update.sh');
const applyLinux = read('apply-update-linux.sh');
const launcherMac = read('macos-app-shell', 'launcher');
const relaunchMac = read('relaunch.sh');
const winLauncher = read('win-launcher.js');
const uninstallPs1 = read('uninstall-win.ps1');
const iss = read('win', 'workbabby.iss');
const standaloneWindow = read('standalone-window.js');
const standaloneApp = read('standalone-app.js');
const debBuild = read('build-linux-deb.sh');
const platformLinux = read('native-shell', 'platform_linux.c');
const has = (text, snippet, message) => assert.ok(text.includes(snippet), message || snippet);
const count = (text, snippet) => text.split(snippet).length - 1;

test('旧 succeeded 计划不再吞掉新版本提示，也不借旧凭据判成功', () => {
  has(inject, "if (status.hasUpdate) return false;\n        var planTarget = String((status.plan && status.plan.targetVersion) || plan.targetVersion || '');");
  has(inject, "if (status.hasUpdate) return null;\n      if (String(iv.version) !== String(iv.targetVersion)) return null;");
});

test('计划应用失败由 watchdog 落终态，手动处理类错误拒绝再次安装', () => {
  has(daemon, 'function terminalizeApplyingPlan(attemptId, errorCode, lastError) {');
  has(daemon, "terminalizeApplyingPlan(attemptId, 'no-receipt', '安装脚本未能启动');");
  has(daemon, "terminalizeApplyingPlan(attemptId, 'timeout', '安装超时');");
  has(daemon, "terminalizeApplyingPlan(attemptId, 'manual-required', '安装脚本仍在运行 需手动处理');");
  has(daemon, 'terminalizeApplyingPlan(updatePlan && updatePlan.attemptId, blocked.code, blocked.message);');
  has(daemon, 'function planRequiresManualAction(plan) {');
  has(daemon, "if (updatePlan && updatePlan.state === 'terminal' && planRequiresManualAction(updatePlan)) {");
  has(daemon, 'manualRequired: !!(activeAttempt && activeAttempt.manualRequired) || planRequiresManualAction(updatePlan),');
  has(daemon, 'function clearUpdateAttemptState() {');
  assert.ok(count(daemon, 'clearUpdateAttemptState();') >= 5, '计划终态/降级/成功/创建必须清理旧 attempt');
  has(daemon, "const attemptMatches = updateState.attempt &&\n    (!updateState.attemptId || String(updateState.attempt.attemptId || '') === String(updateState.attemptId));");
  // 回滚阶段允许越过总截止时间，结果监听器不能提前停表。
  has(daemon, 'getUpdateAttemptTiming(updateState.attempt).expired &&');
  has(daemon, '!isUpdateAttemptActive(updateState.attempt, Date.now()))');
});

test('跨平台更新检查/安装：忙碌守卫、摘要与资产归属、候选必须有安装包', () => {
  has(daemon, "if (['downloading', 'verifying', 'installing'].includes(updateState.status) || updateState.attemptId) {\n    return Promise.resolve(updateState);");
  has(daemon, 'updateState.checksumsUrl = packageCandidate ? candidateChecksumsUrl(packageCandidate) : null;');
  has(daemon, 'updateState.mirrors = packageCandidate\n        ? buildUpdateMirrors(candidates, packageCandidate, packageCandidate.asset)');
  assert.equal(count(daemon, 'const latestCandidate = selectBestUpdateCandidate((candidates || []).filter((candidate) => candidate && candidate.asset));'), 2, '无当前平台安装包的候选不得成为 latest');
  has(daemon, 'const knownShas = Array.from(new Set([knownSha, expectedSha, ...mirrors.map(mirrorShaOf)].filter(Boolean)));');
  has(daemon, 'if (updateState.status === \'installing\' && updateState.attemptId) {\n    return Promise.resolve({\n      ok: true,\n      alreadyRunning: true,');
  has(daemon, "if (!normalizedExpectSha) return { ok: false, reason: '缺少可信的 SHA-256 校验值' };");
  has(daemon, 'if (!profileOwnsUpdateAsset(updateState.assetName, updateState.assetFromManifest === true, updateState.assetProfileId)) {');
  has(daemon, 'if (cache.assetName && !profileOwnsUpdateAsset(cache.assetName, cache.assetFromManifest === true, cache.assetProfileId)) return false;');
  assert.equal(count(daemon, 'const staticSourcesComplete = usableStatic.length === order.length &&'), 2, '所有来源都成功且支持当前平台才可短路');
  assert.equal(count(daemon, 'if (staticSourcesComplete && staticBest && semverCompare(staticBest.version, DAEMON_VERSION) <= 0) {'), 2);
});

test('资产归属判定拒绝共享数据目录里的其它产品缓存', () => {
  const start = daemon.indexOf('function profileOwnsUpdateAsset(');
  const end = daemon.indexOf('\n}\n', start) + 3;
  assert.ok(start > 0 && end > start);
  const { releaseAssetPrefixesFor, linuxDebPrefixesFor } = require('../update-service.js');
  const sandbox = { path, PROFILE: { id: 'workbuddy-ai' }, releaseAssetPrefixesFor, linuxDebPrefixesFor };
  vm.createContext(sandbox);
  vm.runInContext(daemon.slice(start, end) + '\nthis.check = profileOwnsUpdateAsset;', sandbox);
  assert.equal(sandbox.check('WorkBabby-AI-Setup-5.2.0.25.exe', false, null), true);
  assert.equal(sandbox.check('WorkBabby-CN-Setup-5.2.0.25.exe', false, null), false);
  assert.equal(sandbox.check('CodeBabby-CN-Setup-5.2.0.25.exe', false, null), false);
  assert.equal(sandbox.check('WorkBabby-AI_5.2.0.25_amd64.deb', false, null), true);
  assert.equal(sandbox.check('WorkBabby-CN_5.2.0.25_amd64.deb', false, null), false);
  assert.equal(sandbox.check('Renamed-Installer.exe', true, 'workbuddy-ai'), true);
  assert.equal(sandbox.check('Renamed-Installer.exe', true, 'workbuddy-cn'), false);
});

test('Windows 更新脚本：清理旧备份不嵌套、全量回拷用户文件、回滚重持锁、Setup 杀进程树', () => {
  has(applyPs1, 'function Reset-ApplyBackupDir {');
  has(applyPs1, 'throw "无法清理旧备份目录 $Path 可能仍被占用 请关闭占用进程后重试"');
  assert.ok(count(applyPs1, 'Reset-ApplyBackupDir -Path $oldDir') >= 4, 'Setup/Runtime/Delta/Full 备份前都要严格清空旧回滚点');
  has(applyPs1, 'if ((-not $isRuntimePatch) -and (-not $isDeltaPatch) -and (Test-Path -LiteralPath $oldDir)) {');
  has(applyPs1, 'if ($lifecycleValidated -and [string]::IsNullOrWhiteSpace($script:MaintenanceLockPath)) {');
  has(applyPs1, "if ($lifecycleValidated -and [string]::IsNullOrWhiteSpace($script:MaintenanceLockPath)) {\n    try { Write-ApplyMaintenanceLock } catch { Write-ApplyLog \"回滚前重建维护锁失败 $($_.Exception.Message)\" }");
  has(applyPs1, "taskkill.exe') /PID $installer.Id /T /F");
  has(winLauncher, "if (state.terminal === 'unmodified') {\n      // 与 Go 原生启动器一致");
  has(winLauncher, "try { releaseMaintenanceLock(DATA_DIR); } catch (_) {}\n      log('更新恢复脚本未改动安装目录 已释放维护锁 attempt=' + attemptId);");
});

test('macOS 更新：临时挂载点、回环保留环境、清理旧备份、停旧窗口并绕过代理', () => {
  has(daemon, "mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), 'workbabby-dmg-'))");
  assert.ok(!daemon.includes("const mountPoint = '/Volumes/'"), '不得写死 /Volumes 挂载点');
  has(applyMac, 'stop_panel_windows() {');
  has(applyMac, 'stop_daemons\nstop_panel_windows\nPORT_READY=0');
  has(applyMac, 'launch_app() {');
  has(applyMac, 'open_args=(-n --env "WBSWITCH_PROFILE=$PROFILE" --env "WBSWITCH_PORT=$env_port")');
  has(applyMac, 'WBSWITCH_DATA_DIR="$WBSWITCH_DATA_DIR"');
  has(applyMac, 'curl -fsS --noproxy \'*\' --max-time 1 "http://127.0.0.1:${UI_PORT}/api/status"');
  has(applyMac, '"$LSREGISTER" -u "$OLD_PATH"');
  has(applyMac, 'rm -rf "$OLD_PATH"');
  has(launcherMac, 'curl -s --noproxy \'*\' --max-time 1 "http://127.0.0.1:${UI_PORT}/api/status"');
  assert.equal(count(relaunchMac, 'curl -s --noproxy \'*\' -m 1 "http://127.0.0.1:${UI_PORT}/api/status"'), 2);
});

test('Linux 更新：失败关闭摘要、同版本强制覆盖、停旧窗口并重建面板', () => {
  has(applyLinux, 'DEBIAN_FRONTEND=noninteractive "$apt_bin" install -y --reinstall "$stage/package.deb"');
  has(applyLinux, 'if [ -z "$EXPECTED_SHA256" ]; then\n    log "缺少安装包 SHA-256 校验值，已停止安装"\n    return 1');
  has(applyLinux, 'stop_panel_windows() {');
  has(applyLinux, 'open_panel_window() {');
  has(applyLinux, 'stop_panel_windows\nstop_daemon');
  has(applyLinux, 'if wait_daemon_version "${DEB_VERSION:-}" "新版 daemon" 45; then\n  open_panel_window');
  has(applyLinux, 'if wait_daemon_version "$PREVIOUS_VERSION" "旧版 daemon" 45; then\n    open_panel_window');
  has(debBuild, 'cn) desktop_profile="workbuddy-cn"');
  has(debBuild, 'ai) desktop_profile="workbuddy-ai"');
  has(debBuild, 'StartupWMClass=workbabby-$desktop_profile');
  has(platformLinux, 'snprintf(wm_class, sizeof(wm_class), "workbabby-%s", g_profile)');
});

test('非 Windows 下载固定残卷续传并轮换镜像，网络错误不删除 .part', () => {
  has(daemon, "const partPath = target + '.part';");
  assert.ok(!daemon.includes("const tempTarget = target + '.part.' + process.pid"));
  has(daemon, 'const mirrors = updateDownloadMirrors(assetName).filter');
  has(daemon, 'const maxAttempts = Math.max(UPDATE_DOWNLOAD_ATTEMPTS, mirrors.length * 2);');
  has(daemon, "下载中断 已保留 ' + formatMegabytes(kept) + ' 点重试可从中断处续传'");
  assert.ok(!daemon.slice(daemon.indexOf('async function downloadUpdateInternal'), daemon.indexOf('// 计算文件 SHA-256')).includes('tempTarget'));
});

test('卸载清理更新回滚目录，面板版本握手覆盖构建号', () => {
  has(uninstallPs1, "foreach ($suffix in @('.old', '.old-runtime', '.old-delta')) {");
  has(uninstallPs1, "$appLeaf + '.setup-backup-*'");
  has(iss, 'Type: filesandordirs; Name: "{app}.old"');
  has(iss, 'Type: filesandordirs; Name: "{app}.old-runtime"');
  has(iss, 'Type: filesandordirs; Name: "{app}.old-delta"');
  has(standaloneApp, 'var buildChanged = !!(p.buildId && WDD_PANEL_BUILD_ID');
  has(standaloneWindow, 'function isStandalonePanelFetchHeaders(headers)');
  has(daemon, 'buildId: DAEMON_BUILD_ID');
});
