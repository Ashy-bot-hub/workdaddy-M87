'use strict';

// 启动关键路径性能迭代：listen 不再承担非关键同步扫描/取钥/恢复；
// /api/status 立即响应，其余 API 与后台写任务等待启动闸门（关键恢复完成后放行）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const daemonSource = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const libSource = fs.readFileSync(path.join(__dirname, '..', 'lib.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function gateBlock() {
  const start = daemonSource.indexOf('let startupGate = null;');
  const end = daemonSource.indexOf('function startServer() {', start);
  assert.ok(start > 0 && end > start, '启动闸门实现必须可定位');
  return daemonSource.slice(start, end);
}

test('启动闸门分片串行执行：延迟步骤不阻塞 listen，单步异常不阻断后续且完成后放行', async () => {
  const sandbox = {
    logs: [],
    log: (line) => sandbox.logs.push(String(line)),
    timers: [],
    immediates: 0,
    setTimeout: (fn, ms) => {
      const handle = { fn, ms, unref() { this.unreffed = true; } };
      sandbox.timers.push(handle);
      return handle;
    },
    setImmediate: (fn) => { sandbox.immediates += 1; setImmediate(fn); },
  };
  vm.createContext(sandbox);
  vm.runInContext(gateBlock() + `
    this.api = {
      deferStartupStep,
      startDeferredStartup,
      setResolver: (fn) => { resolveStartupGate = fn; },
      state: () => ({ started: startupDeferredStarted, completed: startupDeferredCompleted, pending: startupDeferredSteps.length }),
    };
  `, sandbox);
  const order = [];
  let released = 0;
  sandbox.api.setResolver(() => { released += 1; });
  sandbox.api.deferStartupStep(async () => { order.push('a'); });
  sandbox.api.deferStartupStep(async () => { order.push('b'); throw new Error('step-boom'); });
  sandbox.api.deferStartupStep(async () => { order.push('c'); });
  assert.deepEqual(order, [], '注册步骤不得同步执行');
  const initial = sandbox.api.state();
  assert.equal(initial.started, false);
  assert.equal(initial.completed, false);
  assert.equal(initial.pending, 3);

  sandbox.api.startDeferredStartup();
  assert.deepEqual(order, [], '监听回调返回前不执行重活');
  assert.equal(sandbox.timers.length, 1);
  assert.equal(sandbox.timers[0].ms, 0, '延迟初始化从 0ms 定时器开始，先让出给 /api/status');
  sandbox.timers[0].fn();
  for (let i = 0; i < 30 && !sandbox.api.state().completed; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(order, ['a', 'b', 'c'], '步骤串行且失败步骤不阻断后续');
  assert.ok(sandbox.immediates >= 3, '每个步骤后分片让出事件循环');
  assert.equal(released, 1, '全部步骤完成后才放行 API 闸门');
  assert.equal(sandbox.api.state().completed, true);
  assert.match(sandbox.logs.join('\n'), /延迟初始化步骤失败.*step-boom/);
});

test('listen 不再同步执行取钥/内置资产/恢复/清理等非关键初始化', () => {
  const wrappedPatterns = [
    /deferStartupStep\(async \(\) => \{\s*try \{ await wdCompatWaitForPrewarm\(450\); \} catch \(_\) \{\}\s*const startupAuthSummary = authResolutionSummary\(\)/,
    /deferStartupStep\(async \(\) => \{\s*initBuiltinAssets\(\);/,
    /deferStartupStep\(async \(\) => \{\s*automationAgentPaths = ensureAgentBridge\(/,
    /deferStartupStep\(async \(\) => \{\s*try \{\s*const reconciled = automationSessionRetention\.reconcileRunning\(DATA_DIR\)/,
    /deferStartupStep\(async \(\) => \{\s*const ownerBootstrap = ensureOwnerPeriodsBootstrap\(\)/,
    /deferStartupStep\(async \(\) => \{ restoreSleepMode\(\); \}\);/,
    /deferStartupStep\(async \(\) => \{\s*runAutomationSchedules\(\);/,
  ];
  for (const pattern of wrappedPatterns) {
    assert.match(daemonSource, pattern, '必须由 deferStartupStep 包装: ' + pattern);
  }
  assert.match(daemonSource, /function recoverSessionSyncBackupsAtStartup\(\) \{\s*const sessionBackupRecovery = sessionSync\.recoverSyncBackups\(/);
  assert.match(daemonSource, /deferStartupStep\(async \(\) => \{ recoverSessionSyncBackupsAtStartup\(\); \}\);/);
  assert.match(daemonSource, /deferStartupStep\(async \(\) => \{ restoreSleepMode\(\); \}\);/);
  // 顶层不再有这些同步调用（只有缩进在延迟步骤里的调用）
  for (const call of ['initBuiltinAssets();', 'refreshAskModeIfEnabled();', 'refreshAutoContinueIfEnabled();', 'startClientRunningMonitor();', 'restoreSleepMode();']) {
    const lines = daemonSource.split('\n').filter((line) => line === call);
    assert.equal(lines.length, 0, '顶层仍存在同步启动调用: ' + call);
  }
  assert.equal(daemonSource.split('\n').filter((line) => line === 'const startupAuthSummary = authResolutionSummary();').length, 0,
    '登录信息解析不得在顶层同步执行');
  assert.equal(daemonSource.split('\n').filter((line) => line === 'const ownerBootstrap = ensureOwnerPeriodsBootstrap();').length, 0,
    '归属账本引导不得阻塞监听');
  const startupLogPos = daemonSource.indexOf("log('WorkBuddy 多账号切换器启动 (CDP 模式)');");
  const startServerPos = daemonSource.indexOf('\nstartServer();');
  assert.ok(startupLogPos > 0 && startServerPos > startupLogPos, '启动日志后进入 startServer');
});

test('后台任务在延迟初始化完成前不写库；关键恢复仍排在任何写任务之前', () => {
  assert.match(daemonSource, /if \(typeof startupDeferredCompleted !== 'undefined' && !startupDeferredCompleted\) return;\s*officialDeletionWatchTick\('timer'\)/,
    '官方删除监视在闸门放行前不执行');
  const journalPos = daemonSource.indexOf("deferStartupStep(async () => {\n      log('[shared-pool] 检测到未完成的去重 journal");
  const syncBackupCall = daemonSource.indexOf("deferStartupStep(async () => { recoverSessionSyncBackupsAtStartup(); });");
  const deleteStart = daemonSource.indexOf("deferStartupStep(async () => {\n  try {\n    await Promise.resolve()\n      .then(() => sessionDeleteCleanup.start())");
  const ownership = daemonSource.indexOf("deferStartupStep(async () => {\n  try {\n    if (fs.existsSync(OWNERSHIP_MIGRATION_FILE))");
  const auth = daemonSource.indexOf('const startupAuthSummary = authResolutionSummary();');
  assert.ok(journalPos > 0 && syncBackupCall > journalPos, '去重 journal 修复与追加同步恢复必须最先登记');
  assert.ok(deleteStart > syncBackupCall && ownership > deleteStart, '恢复完成前不得排队删除清理/归属迁移写入');
  assert.ok(auth > ownership, '登录信息解析属于非关键初始化，排在恢复之后');
  assert.match(daemonSource, /const startupGate = new Promise|startupGate = new Promise\(\(resolve\) => \{ resolveStartupGate = resolve; \}\);/,
    'listen 前创建启动闸门');
  assert.match(daemonSource, /startupGate\.then\(dispatchApi, failApiRequest\);\s*return;/,
    '非 /api/status 请求等待启动闸门');
  assert.match(daemonSource, /if \(apiPath === '\/api\/status' \|\| !startupGate \|\| startupDeferredCompleted\) \{\s*dispatchApi\(\);/,
    '/api/status 立即响应');
  assert.match(daemonSource, /schedulePackageCleanupAfterStartup\(\);\s*startDeferredStartup\(\);/,
    'listen 回调启动延迟初始化');
});

test('lib 取钥快路径优先本地安装候选并支持异步预热，失败时才回退完整进程/注册表发现', () => {
  assert.match(libSource, /function wdCompatFastExeCandidates\(\)/);
  assert.match(libSource, /function wdCompatWindowsExeCandidates\(options = \{\}\) \{[\s\S]*?if \(!options\.fast\) candidates\.push\(\.\.\.wdCompatDiscoveredWindowsExeCandidates/);
  const staticStart = libSource.indexOf('function wdCompatStaticKey()');
  const staticEnd = libSource.indexOf('/** 只有「已有缓存密钥', staticStart);
  const staticBlock = libSource.slice(staticStart, staticEnd);
  const fastCall = staticBlock.indexOf('wdCompatTryDeriveKey(wdCompatFastExeCandidates())');
  const fullCall = staticBlock.indexOf('wdCompatTryDeriveKey(wdCompatExeCandidates())');
  assert.ok(staticStart > 0 && fastCall > 0 && fullCall > fastCall, '快路径必须在完整发现之前');
  assert.match(libSource, /if \(WD_COMPAT\.usedFastCandidate\) WD_COMPAT\.preferDiscovered = true;/,
    '快路径密钥解不开时轮换回退完整发现');
  assert.match(libSource, /function wdCompatPrewarmKey\(\)/);
  assert.match(libSource, /function wdCompatWaitForPrewarm\(timeoutMs = 450\)/);
  assert.match(libSource, /wdCompatPrewarmKey, \/\/ \[wd-compat\]/);
  assert.match(libSource, /wdCompatWaitForPrewarm, \/\/ \[wd-compat\]/);
  assert.match(daemonSource, /wdCompatPrewarmKey, \/\/ \[wd-compat\]/);
  assert.match(daemonSource, /wdCompatWaitForPrewarm, \/\/ \[wd-compat\]/);
  assert.match(daemonSource, /try \{ if \(typeof wdCompatPrewarmKey === 'function'\) wdCompatPrewarmKey\(\); \} catch \(_\) \{\}/);
});

test('daemon 启动关键路径顺序：锁 → 恢复 → 监听 → 延迟初始化', () => {
  const lock = daemonSource.indexOf('if (!acquireDaemonLock()) {');
  const gate = daemonSource.indexOf('startupGate = new Promise((resolve) => { resolveStartupGate = resolve; });');
  const auth = daemonSource.indexOf('const startupAuthSummary = authResolutionSummary();');
  const start = daemonSource.indexOf('\nstartServer();');
  assert.ok(lock > 0 && gate > lock && auth > gate && start > auth, '关键顺序必须保持');
});
