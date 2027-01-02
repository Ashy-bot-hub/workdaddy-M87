'use strict';
// 成长计划 Buddy 状态与领取：visible.has_buddy 解锁判定、新手任务待领取标记、
// 协议签署与 buddy/first 调用顺序，以及内置自动领取任务的结构约束。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const automation = require('../automation.js');
const { PROFILES } = require('../profiles.js');
const {
  claimFirstBuddyFlow,
  fetchDailyProgress,
  normalizeDailyProgress,
} = require('../growth-daily.js');

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test('normalizeDailyProgress 保留新手 Buddy 待领取与协议状态', () => {
  const progress = normalizeDailyProgress([], { state: 'idle', available: false }, {
    buddyKnown: true,
    firstBuddyClaimable: true,
    agreementAgreed: false,
    buddies: [],
    activeBuddy: false,
  });
  assert.equal(progress.cat.state, 'locked');
  assert.equal(progress.cat.firstBuddyClaimable, true);
  assert.equal(progress.cat.agreementAgreed, false);
  const unlocked = normalizeDailyProgress([], { state: 'idle', available: true }, { buddyKnown: true });
  assert.equal(unlocked.cat.firstBuddyClaimable, false);
  // 已拥有 Buddy 后官方仍返回 first_buddy completed：按已领取展示，不能继续显示未完成。
  const claimed = normalizeDailyProgress([{ task_code: 'first_buddy', title: '领取一只 Buddy', accept_status: 'completed', progress: { current: 0, target: 1 }, reward_buddy: true }], { state: 'idle' }, { buddyKnown: true, firstBuddyClaimed: true });
  assert.equal(claimed.growth.tasks[0].state, 'claimed');
  assert.equal(claimed.growth.completed, 1);
  assert.equal(unlocked.cat.agreementAgreed, false);
});

test('fetchDailyProgress 以 visible.has_buddy 判断已解锁，并标记新手任务待领取', async () => {
  const responses = {
    '/v2/activity/growth/tasks': { code: 0, data: { tasks: [
      { task_code: 'first_buddy', title: '领取一只 Buddy', accept_status: 'completed', progress: { current: 1, target: 1 }, reward_buddy: true, reward_credit: 300, reward_energy: 8 },
    ] } },
    '/activity/growth/buddy/travel/status': { code: 0, data: { state: 'idle', daily_limit_reached: false } },
    '/activity/growth/buddy/info': { code: 0, data: { buddy: null } },
    '/activity/growth/buddy/list': { code: 0, data: { buddies: [] } },
    '/activity/growth/buddy/visible': { code: 0, data: { buddy_visible: false, has_buddy: false } },
    '/activity/growth/buddy/agreement': { code: 0, data: { agreed: false } },
    '/activity/growth/buddy/quota': { code: 0, data: { affordable: 0, balance: 0, cost_per_open: 10 } },
    '/activity/growth/lottery/chances': { code: 0, data: { balance: 0 } },
  };
  const fetchImpl = async (url) => {
    const pathname = new URL(url).pathname;
    return jsonResponse(responses[pathname] || { code: 0, data: {} });
  };
  const progress = await fetchDailyProgress('token', { apiHost: 'https://www.workbuddy.cn', fetchImpl });
  assert.equal(progress.cat.state, 'locked');
  assert.equal(progress.cat.firstBuddyClaimable, true);
  assert.equal(progress.cat.agreementAgreed, false);
  assert.equal(progress.growth.tasks.length, 1);
  assert.equal(progress.growth.tasks[0].state, 'completed');

  // visible 已标记有 Buddy，即使 info/list 偶发为空也不能回退成未解锁。
  responses['/activity/growth/buddy/visible'] = { code: 0, data: { buddy_visible: true, has_buddy: true } };
  const unlocked = await fetchDailyProgress('token', { apiHost: 'https://www.workbuddy.cn', fetchImpl });
  assert.equal(unlocked.cat.available, true);
  assert.equal(unlocked.cat.state, 'idle');
  assert.equal(unlocked.cat.firstBuddyClaimable, false);
});

test('claimFirstBuddyFlow 未同意协议时先签署再领取，已同意时直接领取', async () => {
  const calls = [];
  const responses = {
    'GET /activity/growth/buddy/agreement': { code: 0, data: { agreed: false } },
    'POST /activity/growth/buddy/agreement': { code: 0, data: { agreed: true } },
    'POST /activity/growth/buddy/first': { code: 0, data: { buddy: { instance_id: 42, name: '星际喵', rarity: 'SR' } } },
  };
  const fetchImpl = async (url, init = {}) => {
    const key = (init.method || 'GET') + ' ' + new URL(url).pathname;
    calls.push(key + (init.body ? ' ' + init.body : ''));
    const body = responses[key];
    return body ? jsonResponse(body) : jsonResponse({ code: 404, msg: 'not found' }, 404);
  };
  const first = await claimFirstBuddyFlow('token', { apiHost: 'https://www.workbuddy.cn', fetchImpl });
  assert.deepEqual(first, { alreadyClaimed: false, agreed: true, buddy: { instanceId: 42, name: '星际喵', rarity: 'SR' } });
  assert.deepEqual(calls, [
    'GET /activity/growth/buddy/agreement',
    'POST /activity/growth/buddy/agreement {"agree":true}',
    'POST /activity/growth/buddy/first',
  ]);

  calls.length = 0;
  responses['GET /activity/growth/buddy/agreement'] = { code: 0, data: { agreed: true } };
  await claimFirstBuddyFlow('token', { apiHost: 'https://www.workbuddy.cn', fetchImpl });
  assert.deepEqual(calls, ['GET /activity/growth/buddy/agreement', 'POST /activity/growth/buddy/first']);

  responses['POST /activity/growth/buddy/first'] = { code: 400, msg: '奖励已领取' };
  const already = await claimFirstBuddyFlow('token', { apiHost: 'https://www.workbuddy.cn', fetchImpl });
  assert.equal(already.alreadyClaimed, true);
});

test('自动领取 Buddy 内置任务随成长能力分发且结构合法', () => {
  const file = path.join(__dirname, '..', 'builtin', 'automations', 'daily-growth-buddy-claim.json');
  const task = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([task.id, task.name, task.enabled, task.trigger.type, task.schedule.type], ['daily-growth-buddy-claim', '自动领取 Buddy', true, 'clientLoaded', 'detect']);
  assert.ok(task.trigger.types.includes('panelOpened'), '面板打开时同样检测可领取 Buddy');
  assert.equal(automation.canManuallyRunTask(task), false, '检测触发任务由程序自动调度');
  assert.doesNotThrow(() => automation.validateTask(task));
  const raw = JSON.stringify(task);
  assert.ok(raw.includes('https://www.workbuddy.cn/activity/growth/buddy/agreement'));
  assert.ok(raw.includes('https://www.workbuddy.cn/activity/growth/buddy/first'));
  assert.ok(!raw.includes('/travel/depart'), '领取任务只负责领取，旅行交给派猫猫旅行任务');
  assert.match(raw, /detectNextAt/, '领取任务写入每个账号的下次检测时间');
  assert.ok(automation.builtinAutomationPresetFiles(PROFILES['workbuddy-cn']).includes('daily-growth-buddy-claim.json'));
  assert.ok(!automation.builtinAutomationPresetFiles(PROFILES['workbuddy-ai']).includes('daily-growth-buddy-claim.json'));
  const travel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'builtin', 'automations', 'buddy-travel.json'), 'utf8'));
  const rawTravel = JSON.stringify(travel);
  assert.equal(travel.schedule.type, 'detect');
  assert.match(rawTravel, /本轮 Buddy 检查失败 5 分钟后重试/);
  const body = travel.steps[0].steps[1].else;
  const buddyCatch = body.find((step) => step.op === 'logic.catch');
  const noBuddyBranch = buddyCatch.steps
    .find((step) => step.op === 'logic.if' && step.condition && step.condition.left === '{{vars.buddyInfo.json.data.buddy}}')
    .then.find((step) => step.op === 'logic.if');
  assert.ok(noBuddyBranch.then.some((step) => step.op === 'state.set' && step.key === 'catSettledDay' && step.value === '{{runtime.time.localDate}}'), '未领养 Buddy 保留今日已处理标记');
  assert.ok(noBuddyBranch.then.some((step) => step.op === 'state.set' && step.key === 'detectNextAt' && step.value === '{{runtime.time.nextDayMs}}'), '未领养 Buddy 下次检测放到次日零点，领取后由触发清除立即出发');
  assert.doesNotMatch(rawTravel, /noBuddy/);
});
