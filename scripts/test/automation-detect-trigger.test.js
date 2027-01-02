'use strict';

// 检测触发：自动化调度按账号 detectNextAt 到期唤醒，内置成长与签到任务改为按到期时间自动执行。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const automation = require('../automation.js');
const { PROFILES } = require('../profiles.js');

const scriptsDir = path.join(__dirname, '..');
const readSource = (name) => fs.readFileSync(path.join(scriptsDir, name), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const readPreset = (name) => JSON.parse(fs.readFileSync(path.join(scriptsDir, 'builtin', 'automations', name), 'utf8'));
const daemonSource = readSource('daemon.js');

function detectTask(id = 'detect-demo') {
  return {
    schemaVersion: 3, id, name: '检测触发测试', enabled: true,
    concurrency: { policy: 'skip' },
    trigger: { type: 'manual', oncePerNavigation: true },
    schedule: { type: 'detect' },
    variables: {}, steps: [{ op: 'log.write', message: 'ok', params: {} }], onSuccess: [], onFailure: [],
  };
}

test('检测触发调度：到期才启动，最早到期前唤醒，同任务两次启动至少间隔 10 秒', () => {
  automation.configureAutomationRuntime({ version: 'test', profileId: 'workbuddy-cn', platform: process.platform });
  const task = automation.validateTask(detectTask());
  let now = 1000000;
  let dueAt = now + 5000;
  const events = [];
  const running = new Set();
  const ticker = automation.createScheduleTicker(null, { detectDue: () => dueAt });
  const start = (item, event) => { events.push([item.id, event]); running.add(item.id); };
  const isRunning = (id) => running.has(id);

  ticker([task], start, isRunning, now);
  assert.equal(events.length, 0, '未到检测时间不启动');
  assert.equal(ticker.nextDueAt([task], now), dueAt, '按账号到期时间精确唤醒');
  now = dueAt;
  ticker([task], start, isRunning, now);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], [task.id, { type: 'schedule', source: 'detect' }]);
  assert.equal(ticker.nextDueAt([task], now), now + 10000, '启动后最小间隔 10 秒');

  running.delete(task.id);
  now += 10000;
  dueAt = now - 1;
  ticker([task], start, isRunning, now);
  assert.equal(events.length, 2, '间隔已过且到期立即再次检测');
  running.delete(task.id);
  dueAt = now + 60000;
  assert.equal(ticker.nextDueAt([task], now), dueAt);
});

test('运行时模板提供次日零点时间 nextDayMs', async () => {
  let seen = null;
  const run = await automation.executeTask({
    schemaVersion: 3, id: 'next-day', name: '次日零点', enabled: true, trigger: { type: 'manual' },
    steps: [{ op: 'state.set', scope: 'task', key: 'at', value: '{{runtime.time.nextDayMs}}' }, { op: 'vars.set', key: 'v', value: '{{runtime.time.nextDayMs}}' }],
    onSuccess: [], onFailure: [],
  }, { now: new Date(2026, 11, 31, 11, 30, 0).getTime(), setState: async (scope, uid, key, value) => { seen = value; } });
  assert.equal(run.ok, true);
  assert.equal(seen, new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
});

function travelWorld(initial) {
  let status = { ...initial };
  const calls = [];
  const state = new Map();
  const httpRequest = async (req) => {
    const pathname = new URL(req.url).pathname;
    calls.push((req.method || 'GET') + ' ' + pathname);
    let data = {};
    if (pathname === '/activity/growth/buddy/info') data = { buddy: { instance_id: 1, name: '猫' } };
    else if (pathname === '/activity/growth/buddy/list') data = { buddies: [{ instance_id: 1, name: '猫' }] };
    else if (pathname === '/activity/growth/buddy/travel/status') data = { ...status };
    else if (pathname === '/activity/growth/buddy/travel/claim') { status = { state: 'idle', daily_limit_reached: false }; data = {}; }
    else if (pathname === '/v2/activity/growth/buddy/travel/config') data = { locations: [{ id: 7 }] };
    else if (pathname === '/v2/activity/growth/buddy/travel/depart') { status = { state: 'traveling', arrive_at: 1893456000, daily_limit_reached: false }; data = {}; }
    return { ok: true, status: 200, headers: {}, text: JSON.stringify({ code: 0, data }), json: { code: 0, data } };
  };
  return {
    calls, state,
    run: () => automation.executeTask(readPreset('buddy-travel.json'), {
      profileId: 'workbuddy-cn',
      now: new Date(2026, 11, 31, 11, 0, 0).getTime(),
      listAccounts: async () => [{ uid: 'u1', nickname: '甲' }],
      httpRequest, log: () => {},
      getState: async (scope, uid, key) => state.get(scope + ':' + uid + ':' + key),
      setState: async (scope, uid, key, value) => { state.set(scope + ':' + uid + ':' + key, value); },
    }),
  };
}

test('旅行检测触发：归来立即领奖并再次派出，下次检测精确到 arrive_at，未到期不请求官方', async () => {
  automation.configureAutomationRuntime({ version: 'test', profileId: 'workbuddy-cn', platform: process.platform });
  const world = travelWorld({ state: 'arrived', daily_limit_reached: false, arrive_at: 1893450000 });
  const first = await world.run();
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(world.calls.filter((line) => /travel\/(claim|depart)$/.test(line)), ['POST /activity/growth/buddy/travel/claim', 'POST /v2/activity/growth/buddy/travel/depart'], '领奖后同轮立即派出');
  assert.equal(world.state.get('account:u1:detectNextAt'), 1893456000 * 1000 + 3000, '下次检测对齐新一次到达时间');

  const before = world.calls.length;
  const early = await automation.executeTask(readPreset('buddy-travel.json'), {
    profileId: 'workbuddy-cn',
    now: 1893456000 * 1000 + 2000,
    listAccounts: async () => [{ uid: 'u1' }],
    httpRequest: async () => { throw new Error('未到检测时间不应请求官方'); },
    log: () => {},
    getState: async (scope, uid, key) => world.state.get(scope + ':' + uid + ':' + key),
    setState: async (scope, uid, key, value) => { world.state.set(scope + ':' + uid + ':' + key, value); },
  });
  assert.equal(early.ok, true);
  assert.equal(world.calls.length, before, '未到期直接跳过');
});

test('旅行检测触发：旅行中只等到达，次数用完与失败分别对齐次日零点与 5 分钟后', async () => {
  automation.configureAutomationRuntime({ version: 'test', profileId: 'workbuddy-cn', platform: process.platform });
  const traveling = travelWorld({ state: 'traveling', arrive_at: 1893459999, daily_limit_reached: false });
  assert.equal((await traveling.run()).ok, true);
  assert.equal(traveling.state.get('account:u1:detectNextAt'), 1893459999 * 1000 + 3000);
  assert.ok(!traveling.calls.some((line) => /travel\/depart$/.test(line)), '旅行中不重复派出');

  const limited = travelWorld({ state: 'idle', daily_limit_reached: true });
  assert.equal((await limited.run()).ok, true);
  assert.equal(limited.state.get('account:u1:detectNextAt'), new Date(2027, 0, 1, 0, 0, 0, 0).getTime(), '次数用完次日零点再检测');

  const failing = travelWorld({ state: 'traveling', arrive_at: 0 });
  failing.state.set('account:u1:detectNextAt', 0);
  // 到达时间为 0 时 1 小时后重试；官方查询失败时 5 分钟后重试。
  assert.equal((await failing.run()).ok, true);
  const failWorld = travelWorld({ state: 'traveling', arrive_at: 1893459999 });
  const store = new Map();
  await assert.rejects(() => automation.executeTask(readPreset('buddy-travel.json'), {
    profileId: 'workbuddy-cn', now: 1000, listAccounts: async () => [{ uid: 'u1' }],
    httpRequest: async () => ({ ok: true, status: 200, headers: {}, text: '{}', json: { code: 500, msg: 'boom' } }),
    log: () => {}, getState: async (scope, uid, key) => store.get(scope + ':' + uid + ':' + key),
    setState: async (scope, uid, key, value) => { store.set(scope + ':' + uid + ':' + key, value); },
  }), /部分账号 Buddy 操作失败/, '账号级错误仍标记任务失败');
  assert.equal(store.get('account:u1:detectNextAt'), 1000 + 300000, '失败 5 分钟后重试');
});

test('签到成功后把下次检测对齐到次日零点，冷却跳过保持冷却到期时间', async () => {
  automation.configureAutomationRuntime({ version: 'test', profileId: 'workbuddy-cn', platform: process.platform });
  const now = new Date(2026, 11, 31, 0, 0, 5).getTime();
  const state = new Map();
  const attempts = [];
  const options = {
    profileId: 'workbuddy-cn', now,
    listAccounts: async () => [{ uid: 'u1' }],
    accountCheckin: async () => { attempts.push(1); return { ok: true, skipped: false }; },
    log: () => {},
    getState: async (scope, uid, key) => state.get(scope + ':' + uid + ':' + key),
    setState: async (scope, uid, key, value) => { state.set(scope + ':' + uid + ':' + key, value); },
  };
  const run = await automation.executeTask(readPreset('daily-account-checkin.json'), options);
  assert.equal(run.ok, true);
  assert.equal(attempts.length, 1);
  assert.equal(state.get('account:u1:detectNextAt'), new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
  const skipped = await automation.executeTask(readPreset('daily-account-checkin.json'), { ...options, now: now + 1000 });
  assert.equal(skipped.ok, true);
  assert.equal(attempts.length, 1, '未到下次检测时间不重复签到');
});

test('检测触发任务按账号状态到期判定：缺检测时间立即到期，账号级状态可清理', () => {
  const start = daemonSource.indexOf('const AUTOMATION_DETECT_KEY = ');
  const end = daemonSource.indexOf('async function automationHttpRequest', start);
  assert.ok(start > 0 && end > start, '检测状态函数必须可切片');
  const store = { data: {} };
  const sandbox = {
    DATA_DIR: '/data', JSON, Number, Object, Array, String, Date, Infinity,
    listAccounts: () => [{ uid: 'u1' }, { uid: 'u2' }],
    readAutomationState: () => JSON.parse(JSON.stringify(store.data)),
    writeAutomationState: (value) => { store.data = JSON.parse(JSON.stringify(value)); },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.automationDetectDueAt = automationDetectDueAt; this.automationDetectStateKey = automationDetectStateKey; this.clearAutomationAccountState = clearAutomationAccountState; this.clearAutomationDetectMarker = clearAutomationDetectMarker;', sandbox);
  const task = { id: 't1' };
  assert.equal(sandbox.automationDetectDueAt(task, 1000), 0, '没有检测时间立即到期');
  store.data[sandbox.automationDetectStateKey('t1', 'u1')] = 5000;
  store.data[sandbox.automationDetectStateKey('t1', 'u2')] = 8000;
  assert.equal(sandbox.automationDetectDueAt(task, 1000), 5000, '取最早到期时间');
  assert.equal(sandbox.automationDetectDueAt(task, 6000), 0, '到期返回 0');
  store.data['["v2","t1","account","u1","growthStreakClaimDay"]'] = '2026-12-31';
  assert.equal(sandbox.clearAutomationAccountState('t1', ['u1'], ['detectNextAt', 'growthStreakClaimDay']), 2);
  assert.equal(store.data[sandbox.automationDetectStateKey('t1', 'u2')], 8000, '只清目标账号的键');
  assert.equal(sandbox.clearAutomationDetectMarker('t1', ['u2']), 1);
  assert.equal(sandbox.automationDetectDueAt(task, 1000), 0);
});

test('成长计划检测到可领取 Buddy 时自动触发领取并阻止 5 分钟内重复触发', () => {
  const start = daemonSource.indexOf('const buddyClaimDetectTriggeredAt = new Map();');
  const end = daemonSource.indexOf('\n// 旧版派猫猫旅行在查询失败时', start);
  assert.ok(start > 0 && end > start, '自动触发函数必须可切片');
  const calls = { started: [], cleared: [], woke: 0 };
  const sandbox = {
    Date, Map, Array, String, Promise,
    readAutomationState: () => ({}), automationRuns: new Map(),
    readCurrentAutomations: () => [{ id: 'daily-growth-buddy-claim', enabled: true }, { id: 'daily-growth-and-buddy', enabled: true }],
    readAutomations: () => [],
    clearAutomationAccountState: (...args) => { calls.cleared.push(args); },
    clearAutomationDetectMarker: (...args) => { calls.cleared.push(args); },
    startAutomationRun: (task, event) => { calls.started.push([task.id, event]); return {}; },
    wakeAutomationScheduler: () => { calls.woke += 1; },
    log: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.triggerBuddyClaimAfterGrowthDetected = triggerBuddyClaimAfterGrowthDetected;', sandbox);
  sandbox.triggerBuddyClaimAfterGrowthDetected(['u1']);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.cleared)), [['daily-growth-buddy-claim', ['u1']]]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.started)), [['daily-growth-buddy-claim', { type: 'detect', source: 'growth-progress' }]]);
  assert.equal(calls.woke, 1);
  sandbox.triggerBuddyClaimAfterGrowthDetected(['u1']);
  assert.equal(calls.started.length, 1, '5 分钟内同一账号不重复触发');
});

test('内置四个任务全部采用检测触发并写入账号级 detectNextAt', () => {
  for (const file of ['buddy-travel.json', 'daily-growth-buddy-claim.json', 'daily-growth-streak-claim.json', 'daily-account-checkin.json']) {
    const task = readPreset(file);
    assert.equal(task.schedule.type, 'detect', file + ' 使用检测触发');
    assert.doesNotThrow(() => automation.validateTask(task, 'workbuddy-cn'));
    const raw = JSON.stringify(task);
    assert.match(raw, /"key":"detectNextAt"/, file + ' 写入 detectNextAt');
    if (file === 'daily-growth-buddy-claim.json') {
      assert.match(raw, /"key":"detectNextAt","value":"\{\{vars\.nextDetectAt\}\}"/, '领取任务写入选定下次检测时间');
    } else {
      assert.match(raw, /"key":"detectNextAt","value":"\{\{runtime\.time\.nextDayMs\}\}"/, file + ' 跨天对齐次日零点');
    }
  }
  assert.ok(automation.builtinAutomationPresetFiles(PROFILES['workbuddy-cn']).includes('daily-growth-buddy-claim.json'));
});
