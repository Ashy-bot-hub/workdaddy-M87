'use strict';

// 登录重启保护：有任务在运行时先等待任务结束再重启客户端；退出失败补拉起客户端；
// 窗口恢复不阻塞重启；进程枚举瞬时字段缺失重试；登录完成立刻失效分组缓存。
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scriptsDir = path.join(__dirname, '..');
const daemonSource = fs.readFileSync(path.join(scriptsDir, 'daemon.js'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const injectSource = fs.readFileSync(path.join(scriptsDir, 'inject.js'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadHostLogin() {
  const start = daemonSource.indexOf("const HOST_LOGIN_STATE_KEY = '__wbsHostLogin';");
  const end = daemonSource.indexOf('function extractAppFromDmg(dmgPath) {', start);
  assert.ok(start > 0 && end > start, '宿主自登代码块必须可定位');
  const calls = {
    backup: 0, enqueue: [], pins: [], logs: [], logout: [], switchTo: [], fetch: 0,
    spaceInvalidated: 0, sidebarInvalidated: 0, revisionBumped: 0,
  };
  let live = null;
  let version = 0;
  let restartResolve = null;
  const sandbox = {
    crypto, AbortSignal, setTimeout, clearTimeout,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
    fs: { statSync: () => ({ mtimeMs: version, size: 1 }) },
    fetch: () => { calls.fetch += 1; return new Promise((resolve) => { restartResolve = resolve; }); },
    HOST: '127.0.0.1', ACTUAL_PORT: 47832, API_TOKEN: 'token',
    switchAccountForProfile: async (uid) => { calls.switchTo.push(uid); return { uid }; },
    accountIdentity: (account) => String((account && account.uid) || ''),
    liveSessionPath: () => '/live/workbuddy-desktop.info',
    readSessionFile: () => live,
    PROFILE: { id: 'workbuddy-cn', kind: 'workbuddy', capabilities: { hostDrivenLogin: true, runningTaskGuard: true } },
    DATA_DIR: '/data', log: (line) => calls.logs.push(String(line)),
    backupCurrent: () => { calls.backup += 1; },
    clearTokenRejected: () => {}, syncActiveAuthFile: () => {}, invalidateCurrentAccountCache: () => {},
    backupAuthRuntimeCache: new Map(), noteAccountSwitchWatermark: () => {},
    ownershipMigration: { enqueue: (uid) => calls.enqueue.push(uid) },
    syncSessionPins: async (from, to) => { calls.pins.push([from, to]); },
    scheduleOAuthStateCleanup: () => {}, wdCompatText: (value) => String(value ?? ''),
    invalidateSpaceIndexCache: () => { calls.spaceInvalidated += 1; },
    invalidateSidebarMapsCache: () => { calls.sidebarInvalidated += 1; },
    bumpSessionListRevision: () => { calls.revisionBumped += 1; },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end), sandbox);
  return {
    sandbox, calls,
    setLive: (value) => { live = value; version += 1; },
    resolveRestart: () => {
      const done = restartResolve;
      restartResolve = null;
      if (done) done({ ok: true, status: 200, json: async () => ({ ok: true }) });
    },
  };
}

const sessionOf = (uid, access, lastRefreshTime = 0) => ({
  account: { uid, nickname: '账号' + uid.slice(0, 2) },
  auth: { accessToken: access, refreshToken: 'r-' + access, sessionState: 's', lastRefreshTime },
});
const waitingInfo = (started) => ({
  mode: 'host', startedAt: Date.now(), expiresAt: Date.now() + 60000, done: false, result: null, error: null,
  fromUid: started.fromUid, liveFile: started.liveFile, beforeKey: started.beforeKey, loginPage: true,
  restored: false, settleSince: 0, liveSignature: '', liveKey: '', phase: 'waiting-tasks',
  runningTasks: { count: 2, titles: ['任务一', '任务二'] }, forceRestart: false,
  readyAt: 0, cancelled: false, superseded: false,
});

const waitUntil = async (predicate, timeoutMs = 1500) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return predicate();
};

test('宿主自登：登录完成立刻失效空间索引并推进版本号 面板立即重读分组', async () => {
  const ctx = loadHostLogin();
  ctx.setLive(sessionOf('aaaa1111-0000', 'old'));
  const started = await ctx.sandbox.prepareHostDrivenLogin();
  const info = waitingInfo(started);
  info.phase = 'waiting';
  info.readyAt = Date.now();
  ctx.setLive(sessionOf('bbbb2222-aaaa', 'new', Date.now()));
  const result = await ctx.sandbox.oauthPollHostDriven('wd_1', info);
  assert.equal(result.result.uid, 'bbbb2222-aaaa');
  assert.deepEqual(
    [ctx.calls.spaceInvalidated, ctx.calls.sidebarInvalidated, ctx.calls.revisionBumped],
    [1, 1, 1],
    '空间索引 侧边栏映射与会话列表缓存都要立即失效'
  );
  assert.deepEqual(ctx.calls.enqueue, ['bbbb2222-aaaa']);
});

test('宿主自登：有任务在运行时先等任务结束再重启 不退出客户端', async () => {
  const ctx = loadHostLogin();
  let running = ['任务一', '任务二'];
  ctx.sandbox.listRunningHostTasks = async () => running.slice();
  ctx.setLive(sessionOf('aaaa1111-0000', 'old'));
  const started = await ctx.sandbox.prepareHostDrivenLogin();
  const info = waitingInfo(started);
  assert.deepEqual(
    plain(await ctx.sandbox.oauthPollHostDriven('wd_w', info)),
    { done: false, waitingTasks: true, runningTasks: { count: 2, titles: ['任务一', '任务二'] } },
    '等待任务阶段回等待任务 不计登录超时'
  );
  const task = ctx.sandbox.startHostLoginRestart('wd_w', info);
  await waitUntil(() => info.phase === 'waiting-tasks');
  assert.equal(info.phase, 'waiting-tasks');
  assert.equal(ctx.calls.fetch, 0, '任务运行期间不得重启或退出客户端');
  running = [];
  await waitUntil(() => ctx.calls.fetch > 0);
  assert.ok(ctx.calls.fetch > 0, '任务结束后继续重启到登录页');
  ctx.resolveRestart();
  await task;
  assert.equal(info.phase, 'waiting');
  assert.ok(info.readyAt > 0);
});

test('宿主自登：等待任务时可立即继续 也可取消且不动客户端', async () => {
  const forced = loadHostLogin();
  forced.sandbox.listRunningHostTasks = async () => ['长任务'];
  forced.setLive(sessionOf('aaaa1111-0000', 'old'));
  const forcedStarted = await forced.sandbox.prepareHostDrivenLogin();
  const forcedInfo = waitingInfo(forcedStarted);
  forcedInfo.runningTasks = { count: 1, titles: ['长任务'] };
  const forcedTask = forced.sandbox.startHostLoginRestart('wd_f', forcedInfo);
  await waitUntil(() => forcedInfo.phase === 'waiting-tasks');
  assert.equal(forced.calls.fetch, 0, '未点立即继续前不重启客户端');
  forcedInfo.forceRestart = true;
  await waitUntil(() => forced.calls.fetch > 0);
  assert.ok(forced.calls.fetch > 0, '立即继续后不再等任务结束');
  forced.resolveRestart();
  await forcedTask;

  const cancelled = loadHostLogin();
  cancelled.sandbox.listRunningHostTasks = async () => ['长任务'];
  cancelled.setLive(sessionOf('aaaa1111-0000', 'old'));
  const cancelStarted = await cancelled.sandbox.prepareHostDrivenLogin();
  const cancelInfo = waitingInfo(cancelStarted);
  cancelInfo.runningTasks = { count: 1, titles: ['长任务'] };
  const cancelTask = cancelled.sandbox.startHostLoginRestart('wd_c', cancelInfo);
  await waitUntil(() => cancelInfo.phase === 'waiting-tasks');
  cancelInfo.cancelled = true;
  await cancelTask;
  assert.equal(cancelled.calls.fetch, 0, '等待任务阶段取消不重启客户端');
  assert.equal(cancelled.calls.switchTo.length, 0, '客户端没动过 无需切回原账号');
});

test('面板：任务运行中提示等待并可立即继续 登录完成后带 refreshSpaces 强刷分组', async () => {
  const start = injectSource.indexOf('function startSeamlessLogin(mask, body) {');
  const end = injectSource.indexOf('// ===== 主题系统', start);
  assert.ok(start > 0 && end > start);
  const elements = {};
  const handlers = {};
  const mask = {
    __wbsCancel: null,
    querySelector(selector) {
      if (!elements[selector]) {
        elements[selector] = {
          textContent: '', innerHTML: '',
          addEventListener(type, fn) { handlers[selector + ':' + type] = fn; },
        };
      }
      return elements[selector];
    },
  };
  const replies = [
    { ok: true, done: false, waitingTasks: true, runningTasks: { count: 2, titles: [] } },
    { ok: true, done: true, result: { uid: 'bbbb2222-aaaa', nickname: '新账号' } },
  ];
  const calls = { force: 0, refreshOptions: [] };
  const sandbox = {
    api: (url) => {
      if (url === '/api/oauth/start') return Promise.resolve({ ok: true, loginId: 'wd_w', hostDriven: true, loginPage: true, waitingTasks: true, runningTasks: { count: 2, titles: [] } });
      if (url.startsWith('/api/oauth/poll')) return Promise.resolve(replies.shift() || { ok: true, done: false });
      if (url === '/api/oauth/force') { calls.force += 1; return Promise.resolve({ ok: true }); }
      return Promise.resolve({ ok: true });
    },
    CAPS: { clientName: 'WorkBuddy' }, WDD_STANDALONE: true, root: {},
    refresh: () => {},
    refreshSessionsSilently: (options) => { calls.refreshOptions.push(options || {}); },
    closeLoginModal: () => {},
    resolveAccountLabel: (account, fallback) => fallback,
    toast: () => {},
    setBuildTimeout: () => {},
    setTimeout: (fn) => setTimeout(fn, 0), clearTimeout, String, JSON, Promise, Error, Number, encodeURIComponent,
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end), sandbox);
  sandbox.startSeamlessLogin(mask, { innerHTML: '' });
  await waitUntil(() => elements['#wbs-login-status'] && elements['#wbs-login-status'].textContent === '有 2 个任务正在运行 任务结束后自动继续登录');
  assert.equal(elements['#wbs-login-status'].textContent, '有 2 个任务正在运行 任务结束后自动继续登录');
  assert.match(elements['.wbs-modal-actions'].innerHTML, /id="wbs-login-force"[^>]*>立即继续</);
  assert.match(elements['.wbs-modal-actions'].innerHTML, /id="wbs-login-cancel2"/);
  const forceClick = handlers['#wbs-login-force:click'];
  assert.equal(typeof forceClick, 'function', '立即继续按钮必须可点');
  forceClick();
  await waitUntil(() => calls.force === 1 && calls.refreshOptions.length > 0);
  assert.equal(calls.force, 1, '点击立即继续会请求跳过等待');
  assert.ok(
    calls.refreshOptions.some((item) => item.force === true && item.refreshSpaces === true),
    '登录完成必须带 refreshSpaces 强刷分组'
  );
});

test('登录重启可靠性与提速：退出失败补拉起 窗口恢复不阻塞 枚举不完整重试', async () => {
  const slice = (from, to) => {
    const start = daemonSource.indexOf(from);
    const end = daemonSource.indexOf(to, start + from.length);
    assert.ok(start >= 0 && end > start, `无法定位代码块: ${from}`);
    return daemonSource.slice(start, end);
  };
  const logout = slice("if (req.method === 'POST' && p === '/api/logout')", "if (req.method === 'POST' && p === '/api/oauth/start')");
  assert.match(logout, /catch \(e\) \{[\s\S]{0,500}workBuddyRunningAsync\(\)[\s\S]{0,300}relaunchWorkBuddy\(\)/, '退出途中失败也要把客户端重新拉起');
  const relaunch = slice('function relaunchWorkBuddy() {', '/* ================= 自动领取积分');
  assert.doesNotMatch(relaunch, /for \(let attempt = 0; attempt < 5; attempt\+\+\)/, '窗口恢复不能串行阻塞重启');
  assert.match(relaunch, /void restoreWorkBuddyWindowWhenReady\(child\.pid\)/);
  const quit = slice('async function quitWorkBuddy()', '/** 探测 WorkBabby.app');
  assert.match(quit, /stillRunning === true[\s\S]{0,200}clearHostRestartHold/, '确认客户端仍在运行才撤销退出豁免');
  assert.match(injectSource, /refreshSessionsSilently\(\{ force: true, refreshSpaces: true \}\)/, '登录完成与账号变化都要强刷分组');
  assert.match(injectSource, /refreshSpaces: !\!\(options && options\.refreshSpaces\)/, '静默刷新要能透传 refreshSpaces');
  assert.match(daemonSource, /if \(url\.searchParams\.get\('refreshSpaces'\) === '1'\) spaceIndexCache\.at = 0;/, 'refreshSpaces 仍要清空间缓存');

  // 进程枚举瞬时字段缺失时重试，不能直接中止登录
  const verifyStart = daemonSource.indexOf('async function verifiedWindowsWorkBuddyProcessesAsync(binary) {');
  const verifyEnd = daemonSource.indexOf('async function revalidateWindowsWorkBuddyProcessAsync', verifyStart);
  assert.ok(verifyStart > 0 && verifyEnd > verifyStart);
  let attempts = 0;
  const sandbox = {
    PROFILE_BINARY_NAMES: new Set(['workbuddy.exe']),
    fs: { realpathSync: { native: (value) => value } },
    sleep: async () => {},
    enumerateWindowsWorkBuddyProcessesAsync: async () => {
      attempts += 1;
      if (attempts === 1) return { processes: [], skipped: 1, errors: [{ message: 'CIM 进程身份字段不完整' }], complete: false };
      return { processes: [{ ProcessId: 10, Name: 'WorkBuddy.exe', ExecutablePath: 'C:\\WorkBuddy\\WorkBuddy.exe' }], skipped: 0, errors: [], complete: true };
    },
    assertProcessEnumerationComplete: (enumeration) => {
      if (enumeration.complete !== true) {
        const error = new Error('无法确认客户端进程状态');
        error.code = 'INCOMPLETE_PROCESS_ENUMERATION';
        throw error;
      }
    },
    filterVerifiedWindowsProcesses: (binary, processes) => processes.slice(),
    attachProcessEnumerationMetadata: (list) => list,
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(verifyStart, verifyEnd), sandbox);
  const list = await sandbox.verifiedWindowsWorkBuddyProcessesAsync('C:\\WorkBuddy\\WorkBuddy.exe');
  assert.equal(attempts, 2, '瞬时枚举不完整会重试一次');
  assert.equal(list.length, 1);
});
