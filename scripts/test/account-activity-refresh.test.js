'use strict';

// 自动包活确认账号活跃后，及时作废连登缓存并通知打开的账号页重查今日活跃与连登，不必退出重进面板。
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { DEFAULT_ROUTINE_MODEL, pickRoutineModel } = require('../automation-model.js');

const scriptsDir = path.join(__dirname, '..');
const readSource = (name) => fs.readFileSync(path.join(scriptsDir, name), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const daemonSource = readSource('daemon.js');
const injectSource = readSource('inject.js');

function routineSandbox() {
  const start = daemonSource.indexOf('async function selectRoutineSendModel(uid, token) {');
  const end = daemonSource.indexOf('\nlet accountSwitchInProgress = false;', start);
  assert.ok(start > 0 && end > start, '例行发送函数必须可切片');
  const calls = { cleared: [], notified: 0, clearedState: [], activity: [] };
  const sandbox = {
    Date, Number, String, Object, Array, Error, Promise, Math, AbortController,
    pickRoutineModel, DEFAULT_ROUTINE_MODEL, DATA_DIR: '/data',
    growthStreakCache: { clear: (uid) => { calls.cleared.push(uid); } },
    recordGrowthTodayActive: (uid, value) => { calls.activity.push([uid, value]); return true; },
    notifyAccountActivityUpdated: () => { calls.notified += 1; },
    clearAutomationAccountState: (taskId, uids, keys) => { calls.clearedState.push([taskId, uids, keys]); },
    recordCloudSession: () => {}, PROFILE: { apiHost: 'https://www.workbuddy.cn' },
    apiHostForToken: (token, fallback) => fallback,
    credentialRejectionKnown: () => false, recoverRejectedAccountFromLocalChain: () => false,
    accountBackupFile: (uid) => 'backup-' + uid, fs: { existsSync: () => true },
    readAccountBackupToken: () => ({ token: 'tk' }),
    withAccountAuthRetry: async (uid, token, run) => run(token), log: () => {},
    loadModelQuotaCatalog: async () => ({ lines: [], models: [] }),
    loadModelQuotaProgress: async () => [], setTimeout: (fn) => { fn(); return 0; },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) +
    '\nthis.selectRoutineSendModel = selectRoutineSendModel;\nthis.routineCloudSend = routineCloudSend;', sandbox);
  return { sandbox, calls };
}

test('云端例行发送确认活跃后作废该账号连登缓存并通知账号页刷新', async () => {
  const run = (options) => {
    const { sandbox, calls } = routineSandbox();
    sandbox.activateGrowthAccount = async () => options.refuse
      ? { conversationId: 'conv-1', sessionId: 'sess-1', stopReason: 'refuse', ok: false }
      : { conversationId: 'conv-1', sessionId: 'sess-1', stopReason: 'end_turn', ok: true };
    sandbox.fetchGrowthTodayActive = async () => ({ is_active: options.active !== false });
    return { sandbox, calls };
  };
  const confirmed = run({});
  await confirmed.sandbox.routineCloudSend({ uid: 'u1' }, { message: '1+1=' });
  assert.deepEqual(confirmed.calls.cleared, ['u1'], '确认活跃后清理该账号连登缓存');
  assert.deepEqual(JSON.parse(JSON.stringify(confirmed.calls.activity)), [['u1', { ok: true, is_active: true }]], '确认活跃后把官方结果写入今日活跃缓存与快照');
  assert.equal(confirmed.calls.notified, 1, '确认活跃后立即通知账号页重查活跃与连登');
  assert.deepEqual(JSON.parse(JSON.stringify(confirmed.calls.clearedState)),
    [['daily-growth-streak-claim', ['u1'], ['detectNextAt', 'growthStreakClaimDay', 'growthStreakRetryAt']]], '活跃后清掉连登领取当天标记与检测时间以便立即补领新解锁档位');

  const inactive = run({ active: false });
  await assert.rejects(() => inactive.sandbox.routineCloudSend({ uid: 'u2' }, { message: '1+1=' }), /活跃地图未更新/);
  assert.deepEqual(inactive.calls.cleared, [], '活跃未确认不清理缓存');
  assert.deepEqual(inactive.calls.activity, [], '活跃未确认不写活跃缓存');
  assert.equal(inactive.calls.notified, 0, '活跃未确认不通知账号页');
  assert.deepEqual(inactive.calls.clearedState, []);

  const refused = run({ refuse: true });
  await assert.rejects(() => refused.sandbox.routineCloudSend({ uid: 'u3' }, { message: '1+1=' }), /云端发送未完成/);
  assert.deepEqual(refused.calls.cleared, []);
  assert.deepEqual(refused.calls.activity, []);
  assert.equal(refused.calls.notified, 0);
  assert.deepEqual(refused.calls.clearedState, []);
});

test('活跃修订号随账号活跃通知递增并唤醒账号长轮询', () => {
  const start = daemonSource.indexOf('let accountsRevision = 1;');
  const mark = daemonSource.indexOf('function notifyAccountActivityUpdated()', start);
  const end = daemonSource.indexOf('\n}\n', mark) + 3;
  assert.ok(start > 0 && mark > start && end > mark, '账号修订通知函数必须可切片');
  const ctx = vm.createContext({ Set, Array, Promise });
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.notifyAccountsUpdated = notifyAccountsUpdated; this.notifyAccountActivityUpdated = notifyAccountActivityUpdated;', ctx);
  let woken = 0;
  vm.runInContext('const probe = () => { woken += 1; }; accountsWatchWaiters.add(probe);', Object.assign(ctx, { woken: 0 }));
  vm.runInContext('notifyAccountActivityUpdated()', ctx);
  assert.equal(vm.runInContext('accountsRevision', ctx), 2);
  assert.equal(vm.runInContext('accountActivityRevision', ctx), 2, '活跃通知同时推进活跃修订号');
  assert.equal(ctx.woken, 1, '立即唤醒账号页长轮询');
  assert.equal(vm.runInContext('accountsWatchWaiters.size', ctx), 0);
});

test('包活任务运行结束同样通知账号页刷新', async () => {
  const summaryStart = daemonSource.indexOf('// 逐账号失败原因脱敏');
  const start = daemonSource.indexOf('function startAutomationRun(');
  const end = daemonSource.indexOf('\nfunction todayStr(', start);
  assert.ok(summaryStart > 0 && summaryStart < start && end > start, 'startAutomationRun 切片必须可定位');
  let notified = 0;
  const sandbox = {
    Date, Math, String, Object, Number, Array, JSON, Error, RegExp, Map, Set, crypto,
    STANDALONE_WINDOW: true, blockingOpsForStandalone: () => [],
    standaloneScheduleSlot: () => 'slot', standaloneSkippedSlots: new Map(), standaloneBlockLog: new Map(),
    automationRuns: new Map(), noteStandaloneBlockedRun: () => {}, log: () => {},
    createTaskState: () => ({ get: async () => undefined, set: async () => {} }),
    readAutomationState: () => ({}), writeAutomationState: () => {},
    DATA_DIR: '', listAccounts: () => [{ uid: 'account-a' }], primaryAccountStore: { get: () => '' }, currentAccount: () => null,
    accountCreditCache: { order: (accounts) => accounts },
    notifyAccountsUpdated: () => { notified += 1; },
    automationHttpRequest: async () => ({}), automationAccountStatus: async () => ({}),
    routineCloudSend: async (account) => ({ active: true, accountUid: account.uid }),
    normalizeToastOptions: (options) => ({ level: 'info', id: '', duration: 4000, ...options }), pushToastEvent: () => {},
    usageAnalytics: { track: () => {} },
    automationFailure: { failureStageOf: () => 'execute_task', readableFailureReason: () => '任务执行失败' },
    automationSessionRetention: { markRunResult: () => {} },
    pruneAutomationSessionsForTask: async () => ({ deleted: 0 }),
    cleanupRoutineCloudSessionsForRun: async () => ({ cleaned: 0, failed: 0 }),
    refreshWorkBuddySessionList: async () => {},
    readCurrentAutomations: () => [{ id: 'keep-accounts-active-hy3-skip-active-today', enabled: true }],
    setTimeout: () => 0, clearTimeout: () => {},
    PROFILE: { id: 'workbuddy-cn' },
    executeTask: async (task, opts) => {
      await opts.sessionCloudCreate({ uid: 'account-a' }, { message: '1+1=' });
      return { ok: true };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(summaryStart, end) + '\nthis.startAutomationRun = startAutomationRun;', sandbox);
  const run = sandbox.startAutomationRun({ id: 'keep-accounts-active-hy3-skip-active-today', enabled: true }, { type: 'manual', source: 'panel' });
  await run.completion;
  assert.equal(run.status, 'success');
  assert.ok(notified > 0, '包活任务结束后也要通知账号页刷新');
});

test('账号页长轮询按活跃修订号触发今日活跃与连登重查', async () => {
  const start = injectSource.indexOf('    var accountWatchStopped = false;');
  const end = injectSource.indexOf('    setBuildTimeout(watchAccountUpdates, 300);', start);
  assert.ok(start > 0 && end > start, '账号长轮询函数必须可切片');
  const calls = { api: [], refreshed: 0, activity: 0, growth: 0 };
  let resolver = null;
  const sandbox = {
    Number, String, Object, Promise,
    alive: true, CAPS: { accounts: true, growthDaily: true },
    document: { visibilityState: 'visible' },
    state: { open: true, accountsRevision: 0, accountActivityRevision: 0, accountGrowthRevision: 0 },
    AbortController: function () { this.signal = {}; },
    api: (url) => { calls.api.push(url); return new Promise((resolve) => { resolver = resolve; }); },
    setBuildTimeout: () => 1,
    clearTimeout: () => {},
    requestAccountSnapshotRefresh: () => { calls.refreshed += 1; },
    fetchActivityForAccounts: () => { calls.activity += 1; },
    fetchDailyProgressForAccounts: () => { calls.growth += 1; },
    scheduleAccountWatch: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end) + '\nthis.watchAccountUpdates = watchAccountUpdates;', sandbox);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const respond = async (body) => {
    await tick();
    const resolve = resolver;
    resolver = null;
    resolve(body);
    await tick();
    await tick();
  };

  sandbox.watchAccountUpdates();
  assert.match(calls.api[0], /\/api\/accounts\/watch\?since=&timeout=25000/);
  await respond({ ok: true, changed: false, revision: '1', activityRevision: '6', growthRevision: '3' });
  assert.equal(sandbox.state.accountActivityRevision, 6, '首次响应只记活跃修订号基线');
  assert.equal(sandbox.state.accountGrowthRevision, 3, '首次响应只记成长修订号基线');
  assert.equal(calls.refreshed, 0);
  assert.equal(calls.activity, 0, '首次基线不触发重查');
  assert.equal(calls.growth, 0, '首次基线不重查成长计划');

  sandbox.watchAccountUpdates();
  assert.match(calls.api[1], /since=1&timeout=25000/);
  await respond({ ok: true, changed: true, revision: '2', activityRevision: '6', growthRevision: '3' });
  assert.equal(calls.refreshed, 1, '普通账号状态变化仍刷新快照');
  assert.equal(calls.activity, 0, '活跃修订号未变不重查连登');
  assert.equal(calls.growth, 0, '成长修订号未变不重查成长计划');

  sandbox.watchAccountUpdates();
  await respond({ ok: true, changed: true, revision: '3', activityRevision: '7', growthRevision: '3' });
  assert.equal(calls.refreshed, 2);
  assert.equal(calls.activity, 1, '活跃修订号变化立即重查今日活跃与连登');
  assert.equal(calls.growth, 0);
  assert.equal(sandbox.state.accountActivityRevision, 7);

  sandbox.watchAccountUpdates();
  await respond({ ok: true, changed: true, revision: '4', activityRevision: '7', growthRevision: '4' });
  assert.equal(calls.refreshed, 3);
  assert.equal(calls.activity, 1);
  assert.equal(calls.growth, 1, '成长修订号变化立即强刷成长计划进度与账号圆环');
  assert.equal(sandbox.state.accountGrowthRevision, 4);
});

test('官方确认的今日活跃立即覆盖缓存与当日快照 在途旧查询不能覆盖', async () => {
  const start = daemonSource.indexOf('const GROWTH_ACTIVITY_CACHE_FILE =');
  const end = daemonSource.indexOf('const growthActivityWarmAt = new Map();', start);
  assert.ok(start > 0 && end > start, '活跃缓存段必须可切片');
  let resolveFetch = null;
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const sandbox = {
    Date, Map, Set, JSON, Object, String, Promise, Number, Math, path, DATA_DIR: '/data',
    fs: { readFileSync: () => { throw new Error('none'); }, writeFileSync: () => {}, renameSync: () => {} },
    setTimeout: () => 0, beijingTodayKey: () => today, console,
    growthStreakCache: { get: async () => ({ status: 'ready', days: 1 }) },
    recoverRejectedAccountFromLocalChain: () => false, credentialRejectionKnown: () => false,
    readAccountBackupToken: () => ({ token: 'tk' }),
    withAccountAuthRetry: async (uid, token, run) => run(token),
    fetchGrowthTodayActive: () => new Promise((resolve) => { resolveFetch = resolve; }),
    fetchGrowthStreak: async () => ({}), apiHostForToken: (token, fallback) => fallback,
    PROFILE: { apiHost: 'https://www.workbuddy.cn' },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) +
    '\nthis.growthTodayActiveCache = growthTodayActiveCache; this.recordGrowthTodayActive = recordGrowthTodayActive;' +
    ' this.cachedGrowthActivity = cachedGrowthActivity; this.loadGrowthTodayActiveForAccount = loadGrowthTodayActiveForAccount;', sandbox);
  const pending = sandbox.growthTodayActiveCache.get('u1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof resolveFetch, 'function', '在途官方查询已发出');
  assert.equal(sandbox.recordGrowthTodayActive('u1', { ok: true, is_active: true, date: today }), true, '确认活跃视为状态变化');
  resolveFetch({ is_active: false, date: today });
  await pending;
  assert.equal(sandbox.growthTodayActiveCache.peek('u1').is_active, true, '在途旧查询不能覆盖已确认活跃');
  assert.equal(sandbox.cachedGrowthActivity('u1').growthTodayActive.is_active, true, '当日快照同步更新');
  const fresh = await sandbox.loadGrowthTodayActiveForAccount('u1');
  assert.equal(fresh.is_active, true, '后续读取直接命中确认结果');
  assert.equal(sandbox.recordGrowthTodayActive('u1', { ok: true, is_active: true, date: today }), false, '重复确认同状态不算变化');
});
