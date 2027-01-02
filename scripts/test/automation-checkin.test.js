'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { executeTask, validateTask } = require('../automation.js');

function daemonSource() {
  return fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function checkinTask(step = {}) {
  return validateTask({
    schemaVersion: 3,
    id: 'checkin-test',
    name: '签到测试',
    enabled: true,
    trigger: { type: 'manual' },
    steps: [{ op: 'account.checkin', ...step }],
    onSuccess: [],
    onFailure: [],
  });
}

test('account.checkin 完整传递官方已签到结果与 saveAs，不伪造 skipped', async () => {
  const result = { uid: 'account-a', ok: true, already: true, code: 10001, message: '今日已签到', verified: true };
  const run = await executeTask(checkinTask({ saveAs: 'checkin' }), {
    currentAccount: async () => ({ uid: 'account-a', rawUid: 'official-a' }),
    accountCheckin: async account => {
      assert.equal(account.uid, 'account-a');
      return result;
    },
  });
  assert.equal(run.ok, true);
  assert.deepEqual(run.result, result);
  assert.deepEqual(run.context.vars.checkin, result);
});

test('失败结果原样返回，不转换成成功或抛出假成功', async () => {
  const failure = { uid: 'account-a', ok: false, code: 500, message: 'HTTP 500', verified: false };
  const run = await executeTask(checkinTask(), {
    currentAccount: async () => ({ uid: 'account-a' }),
    accountCheckin: async () => failure,
  });
  assert.equal(run.ok, true);
  assert.deepEqual(run.result, failure);
});

test('循环签到保留账号上下文，跨账号结果不覆盖', async () => {
  const seen = [];
  const run = await executeTask(validateTask({
    schemaVersion: 3,
    id: 'checkin-loop-test',
    name: '循环签到测试',
    enabled: true,
    trigger: { type: 'manual' },
    steps: [{
      op: 'account.forEach', accounts: 'all', switch: false,
      steps: [{ op: 'account.checkin', saveAs: 'checkin' }],
    }],
    onSuccess: [],
    onFailure: [],
  }), {
    listAccounts: async () => [{ uid: 'account-a' }, { uid: 'account-b' }],
    accountCheckin: async account => {
      seen.push(account.uid);
      return { uid: account.uid, ok: true, code: 0, message: 'ok', verified: true };
    },
  });
  assert.equal(run.ok, true);
  assert.deepEqual(seen, ['account-a', 'account-b']);
  assert.deepEqual(run.result.results.map(item => item.uid), ['account-a', 'account-b']);
  assert.equal(run.context.vars.account, undefined);
});

test('独立应用放行纯 HTTP 内置签到与猫猫旅行 拦截页面操作任务', () => {
  const { taskRunsWithoutHostPage } = require('../automation.js');
  for (const name of ['daily-account-checkin.json', 'buddy-travel.json']) {
    const task = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'builtin', 'automations', name), 'utf8'));
    assert.equal(taskRunsWithoutHostPage(task), true, name + ' 应可在独立应用下运行');
  }
  assert.equal(taskRunsWithoutHostPage({ steps: [{ op: 'account.checkin' }, { op: 'http.requestAsAccount' }] }), true);
  assert.equal(taskRunsWithoutHostPage({ steps: [{ op: 'dom.click' }] }), false);
  assert.equal(taskRunsWithoutHostPage({ steps: [{ op: 'session.send' }] }), false);
  assert.equal(taskRunsWithoutHostPage({ steps: [{ op: 'notify.toast' }] }), true);
  assert.equal(taskRunsWithoutHostPage({ steps: [{ op: 'notify.dismiss', id: 'progress' }] }), true);
  assert.equal(taskRunsWithoutHostPage({ steps: [{ op: 'account.forEach', switch: true, steps: [] }] }), false);
});

test('签到早退与异常都落当天失败记录 避免账号卡片永久停在读取中', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const daemon = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8');
  assert.ok(daemon.includes("message: '账号凭据不可用 请重新登录'"), '无备份凭据的账号要写当天失败记录');
  assert.ok(daemon.includes("message: '账号凭据缺少 accessToken 请重新登录'"), '缺 accessToken 的账号要写当天失败记录');
  assert.ok(daemon.includes('performAccountCheckin(resolvedUid).catch((error) => {'), '未预期异常也要兜底写当天失败记录');
  assert.ok(daemon.includes('saveCheckinCache(Object.assign(loadCheckinCache(), { [resolvedUid]: failed }))'), '异常兜底落缓存');
});

test('跨天刷新账号列表时补触发已启用的签到任务', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const daemon = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8');
  assert.ok(daemon.includes('function maybeTriggerCheckinCatchup('), '存在跨天补触发函数');
  assert.ok(daemon.includes('record && record.date === today'), '按当天签到记录判断缺失账号');
  assert.ok(daemon.includes("taskMatchesEvent(task, 'panelOpened', { source: 'accounts-refresh' })"), '只补触发本来响应 panelOpened 的任务');
  assert.ok(daemon.includes("try { maybeTriggerCheckinCatchup(accounts, dbCheckins, cache, today); } catch (_) {}"), '/api/accounts 刷新时调用补触发');
});

test('内置签到任务区分网络暂时性失败与确定性失败：前者 10 秒短冷却并提示自动重试', async () => {
  const preset = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'builtin', 'automations', 'daily-account-checkin.json'), 'utf8').replace(/^\uFEFF/, ''));
  const state = new Map();
  const keyOf = (scope, uid, key) => [scope, uid || '', key].join('|');
  const logs = [];
  const now = new Date(2026, 11, 31, 8, 0, 0).getTime();
  const results = {
    'net-down': { uid: 'net-down', ok: false, transient: true, code: -1, message: 'fetch failed' },
    'auth-dead': { uid: 'auth-dead', ok: false, transient: false, code: 401, message: '登录身份过期' },
    checked: { uid: 'checked', ok: true, code: 0, message: 'OK' },
  };
  const options = (accountCheckin) => ({
    now,
    profileId: 'workbuddy-cn',
    listAccounts: async () => Object.keys(results).map((uid) => ({ uid })),
    accountCheckin,
    getState: async (scope, uid, key) => state.get(keyOf(scope, uid, key)),
    setState: async (scope, uid, key, value) => { state.set(keyOf(scope, uid, key), value); },
    log: (line) => logs.push(line),
  });
  const run = await executeTask(preset, options(async (account) => results[account.uid]));
  assert.equal(run.ok, true, '单账号失败被 logic.catch 捕获，不中断其他账号');
  assert.equal(state.get(keyOf('account', 'net-down', 'checkinRetryAt')), now + 10000);
  assert.equal(state.get(keyOf('account', 'net-down', 'checkinDay')), undefined);
  assert.equal(state.get(keyOf('account', 'auth-dead', 'checkinRetryAt')), now + 1800000);
  assert.equal(state.get(keyOf('account', 'checked', 'checkinDay')), '2026-12-31');
  assert.ok(logs.some((line) => / net-down 签到暂时失败 网络恢复后自动重试/.test(line)));
  assert.ok(logs.some((line) => / auth-dead 签到失败 30 分钟内不再重试/.test(line)));
  let attempts = 0;
  const skipped = await executeTask(preset, {
    ...options(async () => { attempts += 1; return results.checked; }),
    now: now + 1000,
    listAccounts: async () => [{ uid: 'net-down' }, { uid: 'auth-dead' }],
  });
  assert.equal(skipped.ok, true);
  assert.equal(attempts, 0, '冷却期内不重复请求');
});

test('签到失败不伪装运行成功，暂时性网络失败按 15/30/60 秒自动重试并在成功后停止', async () => {
  const src = daemonSource();
  const summaryStart = src.indexOf('// 逐账号失败原因脱敏');
  const start = src.indexOf('function startAutomationRun(');
  const end = src.indexOf('\nfunction todayStr(', start);
  assert.ok(summaryStart > 0 && summaryStart < start && end > start, 'startAutomationRun 切片必须可定位');
  const automationRuns = new Map();
  const timers = [];
  let notified = 0;
  let claimResult = { uid: 'account-a', ok: false, transient: true, code: -1, message: 'fetch failed' };
  const sandbox = {
    Date, Math, String, Object, Number, Array, JSON, Error, RegExp, Map, Set, crypto,
    STANDALONE_WINDOW: true, blockingOpsForStandalone: () => [],
    standaloneScheduleSlot: () => 'slot', standaloneSkippedSlots: new Map(), standaloneBlockLog: new Map(),
    automationRuns, noteStandaloneBlockedRun: () => {}, log: () => {},
    createTaskState: () => ({ get: async () => undefined, set: async () => {} }),
    readAutomationState: () => ({}), writeAutomationState: () => {},
    DATA_DIR: '', listAccounts: () => [{ uid: 'account-a' }], primaryAccountStore: { get: () => '' }, currentAccount: () => null,
    accountCreditCache: { order: (accounts) => accounts },
    claimDailyForUid: async () => claimResult,
    notifyAccountsUpdated: () => { notified += 1; },
    automationHttpRequest: async () => ({}), automationAccountStatus: async () => ({}), routineCloudSend: async () => ({}),
    normalizeToastOptions: (options) => ({ level: 'info', id: '', duration: 4000, ...options }), pushToastEvent: () => {},
    usageAnalytics: { track: () => {} },
    automationFailure: { failureStageOf: () => 'execute_task', readableFailureReason: () => '任务执行失败' },
    automationSessionRetention: { markRunResult: () => {} },
    pruneAutomationSessionsForTask: async () => ({ deleted: 0 }),
    cleanupRoutineCloudSessionsForRun: async () => ({ cleaned: 0, failed: 0 }),
    refreshWorkBuddySessionList: async () => {},
    readCurrentAutomations: () => [{ id: 'daily-account-checkin', enabled: true }],
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length - 1; },
    clearTimeout: (id) => { if (timers[id]) timers[id].cleared = true; },
    PROFILE: { id: 'workbuddy-cn' },
    executeTask: async (task, opts) => {
      if (!sandbox.skipCheckin) await opts.accountCheckin({ uid: 'account-a' });
      return { ok: true };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(src.slice(summaryStart, end) + '\nthis.startAutomationRun = startAutomationRun;', sandbox);
  const realStart = sandbox.startAutomationRun;
  const task = { id: 'daily-account-checkin', enabled: true };
  const run = realStart(task, { type: 'pageReady', source: 'panel' });
  await run.completion;
  assert.equal(run.status, 'failed', '全部账号签到失败不得显示运行成功');
  assert.equal(run.error, '部分账号签到失败 请查看运行记录');
  assert.ok(notified > 0, '签到结束后通知账号页刷新');
  const firstTimer = timers.filter((item) => !item.cleared).pop();
  assert.equal(firstTimer && firstTimer.ms, 15000, '暂时性失败 15 秒后自动重试整轮');
  sandbox.skipCheckin = true;
  const skippedRun = realStart(task, { type: 'pageReady', source: 'panel' });
  await skippedRun.completion;
  assert.equal(skippedRun.status, 'success');
  assert.equal(firstTimer.cleared, false, '冷却期跳过不清掉待执行的重试定时器');
  sandbox.skipCheckin = false;
  const started = [];
  sandbox.startAutomationRun = (current, event) => { started.push([current.id, event]); return { status: 'running' }; };
  firstTimer.fn();
  assert.equal(JSON.stringify(started), JSON.stringify([['daily-account-checkin', { type: 'retry', source: 'network-retry' }]]));
  for (const expectedDelay of [30000, 60000]) {
    const retryRun = realStart(task, { type: 'retry', source: 'network-retry' });
    await retryRun.completion;
    const timer = timers.filter((item) => !item.cleared).pop();
    assert.equal(timer && timer.ms, expectedDelay);
    timer.fn();
  }
  assert.equal(started.length, 3, '每次重试都携带 network-retry 来源');
  assert.equal(timers.length, 3, '最多自动重试 3 次');
  const exhausted = realStart(task, { type: 'retry', source: 'network-retry' });
  await exhausted.completion;
  assert.equal(exhausted.status, 'failed');
  assert.equal(timers.length, 3, '重试次数用尽后不再安排定时器');
  claimResult = { uid: 'account-a', ok: true, code: 0, message: 'OK' };
  const recovered = realStart(task, { type: 'retry', source: 'network-retry' });
  await recovered.completion;
  assert.equal(recovered.status, 'success');
  assert.equal(timers.length, 3, '签到成功后不再安排重试');
});

// 复用一个 vm 沙箱切片（从「逐账号失败原因脱敏」到 todayStr 之前，含 startAutomationRun
// 与暂时性失败重试函数），让自定义任务也能按同样方式验证整轮重试与边界。
function createTransientRetryHarness() {
  const src = daemonSource();
  const summaryStart = src.indexOf('// 逐账号失败原因脱敏');
  const start = src.indexOf('function startAutomationRun(');
  const end = src.indexOf('\nfunction todayStr(', start);
  assert.ok(summaryStart > 0 && summaryStart < start && end > start, 'startAutomationRun 切片必须可定位');
  const state = {
    automationRuns: new Map(),
    timers: [],
    claimResult: { uid: 'account-a', ok: false, transient: true, code: -1, message: 'fetch failed' },
    currentTasks: [],
    skipCheckin: false,
    cancelTaskIds: new Set(),
    followUpSteps: 0,
    notified: 0,
  };
  const sandbox = {
    Date, Math, String, Object, Number, Array, JSON, Error, RegExp, Map, Set, crypto,
    STANDALONE_WINDOW: true, blockingOpsForStandalone: () => [],
    standaloneScheduleSlot: () => 'slot', standaloneSkippedSlots: new Map(), standaloneBlockLog: new Map(),
    automationRuns: state.automationRuns, noteStandaloneBlockedRun: () => {}, log: () => {},
    createTaskState: () => ({ get: async () => undefined, set: async () => {} }),
    readAutomationState: () => ({}), writeAutomationState: () => {},
    DATA_DIR: '', listAccounts: () => [{ uid: 'account-a' }], primaryAccountStore: { get: () => '' }, currentAccount: () => null,
    accountCreditCache: { order: (accounts) => accounts },
    claimDailyForUid: async () => state.claimResult,
    notifyAccountsUpdated: () => { state.notified += 1; },
    automationHttpRequest: async () => ({}), automationAccountStatus: async () => ({}), routineCloudSend: async () => ({}),
    normalizeToastOptions: (options) => ({ level: 'info', id: '', duration: 4000, ...options }), pushToastEvent: () => {},
    usageAnalytics: { track: () => {} },
    automationFailure: { failureStageOf: () => 'execute_task', readableFailureReason: () => '任务执行失败' },
    automationSessionRetention: { markRunResult: () => {} },
    pruneAutomationSessionsForTask: async () => ({ deleted: 0 }),
    cleanupRoutineCloudSessionsForRun: async () => ({ cleaned: 0, failed: 0 }),
    refreshWorkBuddySessionList: async () => {},
    // 定时器触发时会重新读取任务列表：用可变的 currentTasks 模拟禁用/删除。
    readCurrentAutomations: () => state.currentTasks,
    setTimeout: (fn, ms) => { state.timers.push({ fn, ms, cleared: false }); return state.timers.length - 1; },
    clearTimeout: (id) => { if (state.timers[id]) state.timers[id].cleared = true; },
    PROFILE: { id: 'workbuddy-cn' },
    executeTask: async (task, opts) => {
      if (!sandbox.skipCheckin) await opts.accountCheckin({ uid: 'account-a' });
      if (state.cancelTaskIds.has(task.id)) {
        const active = Array.from(state.automationRuns.values()).find((run) => run.taskId === task.id && run.status === 'running');
        if (active) active.stopRequested = true;
      }
      // 模拟签到之后的查询状态 / 派猫猫旅行 / 写面板状态等后续步骤：整轮重试会再次执行它们。
      state.followUpSteps += 1;
      return { ok: true };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(src.slice(summaryStart, end) + '\nthis.startAutomationRun = startAutomationRun;', sandbox);
  state.sandbox = sandbox;
  return state;
}

test('自定义任务遇暂时性签到失败同样按 15/30/60 秒重试整轮并重跑后续步骤', async () => {
  const harness = createTransientRetryHarness();
  const { sandbox, timers } = harness;
  const customId = 'daily-checkin-cat-travel-panel-status';
  const customTask = { id: customId, enabled: true };
  harness.currentTasks = [customTask];

  // 1) 自定义任务整轮瞬态失败：安排 15 秒重试，且任务后续步骤已执行
  const failedRun = sandbox.startAutomationRun(customTask, { type: 'pageReady', source: 'panel' });
  await failedRun.completion;
  assert.equal(failedRun.status, 'failed', '自定义任务瞬态失败同样如实标记失败');
  assert.equal(failedRun.error, '部分账号签到失败 请查看运行记录');
  const firstTimer = timers.filter((item) => !item.cleared).pop();
  assert.equal(firstTimer && firstTimer.ms, 15000, '自定义任务暂时性失败 15 秒后自动重试整轮');
  const followUpsAfterFirst = harness.followUpSteps;
  assert.ok(followUpsAfterFirst >= 1, '签到后的后续步骤已执行');

  // 2) 冷却期跳过（未发起任何签到尝试）不得清掉待执行的重试定时器
  sandbox.skipCheckin = true;
  const skippedRun = sandbox.startAutomationRun(customTask, { type: 'retry', source: 'detect' });
  await skippedRun.completion;
  assert.equal(skippedRun.status, 'success', skippedRun.error);
  assert.equal(firstTimer.cleared, false, '冷却期跳过不清掉待执行的重试定时器');
  sandbox.skipCheckin = false;

  // 3) 定时器到点：重新读取任务并以 retry/network-retry 重跑该自定义任务
  const realStart = sandbox.startAutomationRun;
  const started = [];
  sandbox.startAutomationRun = (current, event) => { started.push([current.id, event]); return { status: 'running' }; };
  firstTimer.fn();
  assert.equal(JSON.stringify(started), JSON.stringify([[customId, { type: 'retry', source: 'network-retry' }]]));

  // 4) 后续重试仍按 30s/60s 退避，且整轮重跑包含后续步骤，最多 3 次
  const followUpsBeforeRetries = harness.followUpSteps;
  const retryRun1 = realStart(customTask, { type: 'retry', source: 'network-retry' });
  await retryRun1.completion;
  assert.ok(harness.followUpSteps > followUpsBeforeRetries, '重试整轮会重跑任务后续步骤');
  const timer2 = timers[timers.length - 1];
  assert.equal(timer2.ms, 30000);
  timer2.fn();
  const retryRun2 = realStart(customTask, { type: 'retry', source: 'network-retry' });
  await retryRun2.completion;
  const timer3 = timers[timers.length - 1];
  assert.equal(timer3.ms, 60000);
  timer3.fn();
  assert.equal(started.length, 3, '每次重试都携带 network-retry 来源');
  assert.equal(timers.length, 3, '最多自动重试 3 次');
  const exhausted = realStart(customTask, { type: 'retry', source: 'network-retry' });
  await exhausted.completion;
  assert.equal(exhausted.status, 'failed');
  assert.equal(timers.length, 3, '重试次数用尽后不再安排定时器');

  // 5) 成功一次后停止重试
  harness.claimResult = { uid: 'account-a', ok: true, code: 0, message: 'OK' };
  const recovered = realStart(customTask, { type: 'retry', source: 'network-retry' });
  await recovered.completion;
  assert.equal(recovered.status, 'success');
  assert.equal(timers.length, 3, '签到成功后不再安排重试');
});

test('暂时性签到失败重试保留边界：取消不排重试，任务禁用或删除后到点不再启动', async () => {
  const harness = createTransientRetryHarness();
  const { sandbox, timers } = harness;
  const realStart = sandbox.startAutomationRun;
  const started = [];

  // 取消的自定义任务即使出现暂时性失败也不排重试
  const cancelId = 'custom-checkin-cancelled';
  const cancelTask = { id: cancelId, enabled: true };
  harness.currentTasks = [cancelTask];
  harness.cancelTaskIds.add(cancelId);
  const cancelledRun = realStart(cancelTask, { type: 'pageReady', source: 'panel' });
  await cancelledRun.completion;
  assert.equal(cancelledRun.status, 'cancelled');
  assert.equal(timers.length, 0, '取消的运行不安排重试定时器');
  harness.cancelTaskIds.clear();

  sandbox.startAutomationRun = (current, event) => { started.push([current.id, event]); return { status: 'running' }; };

  // 任务被禁用：定时器触发时重新读取任务发现 enabled:false，删除状态且不启动重试
  const disabledId = 'custom-checkin-disabled';
  const disabledTask = { id: disabledId, enabled: true };
  harness.currentTasks = [disabledTask];
  const disabledRun = realStart(disabledTask, { type: 'pageReady', source: 'panel' });
  await disabledRun.completion;
  assert.equal(disabledRun.status, 'failed');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 15000);
  harness.currentTasks = [{ ...disabledTask, enabled: false }];
  timers[0].fn();
  assert.equal(started.length, 0, '任务禁用后定时器到点不再启动重试');
  assert.equal(timers.length, 1, '禁用后不再续排下一次重试');

  // 任务被删除：定时器触发时重新读取找不到任务，同样不启动重试
  const deletedId = 'custom-checkin-deleted';
  const deletedTask = { id: deletedId, enabled: true };
  harness.currentTasks = [deletedTask];
  const deletedRun = realStart(deletedTask, { type: 'pageReady', source: 'panel' });
  await deletedRun.completion;
  assert.equal(deletedRun.status, 'failed');
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 15000);
  harness.currentTasks = [];
  timers[1].fn();
  assert.equal(started.length, 0, '任务删除后定时器到点不再启动重试');
  assert.equal(timers.length, 2, '删除后不再续排下一次重试');

  // 空 taskId 不排定时器（仅保留空 id 保护）
  const anonymousRun = realStart({ enabled: true }, { type: 'pageReady', source: 'panel' });
  await anonymousRun.completion;
  assert.equal(timers.length, 2, '空 taskId 不安排重试定时器');
});
