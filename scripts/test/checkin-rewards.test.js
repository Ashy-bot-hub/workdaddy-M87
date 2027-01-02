'use strict';

// 今日收益记账：签到 / 连登奖励 / 拉新 / Buddy 旅行的官方金额如何落到 daily_reward_records。
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const daemonSource = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

const plain = (value) => JSON.parse(JSON.stringify(value));
function rewardSandbox(overrides) {
  const start = daemonSource.indexOf('// 官方签到响应奖励字段');
  const end = daemonSource.indexOf('/**\n * 用指定账号 accessToken 调用签到接口');
  assert.ok(start > 0 && end > start, '奖励记账函数切片必须可定位');
  const added = [];
  const sandbox = Object.assign({
    crypto, Date, Math, Number, String, Object, Array, Map, Set, JSON, Error, RegExp, URL,
    log: () => {},
    todayStr: () => '2026-12-31',
    dailyProgressCache: { peek: () => null, clear: () => {} },
    CREDIT_USAGE_STORE: {
      async addDailyReward(record) { added.push(record); },
      async trackGrantLots() { return { baseline: true, deltas: [] }; },
    },
  }, overrides || {});
  sandbox.__added = added;
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.api = { checkinRewardFields, checkinStatusRewardFields, recordCheckinReward, recordCheckinStatusReward, fetchCheckinActivityStatus, referralGrantLots, recordReferralGrantRewards, recordTravelGrantRewards, travelGrantFromSegments, recordStreakRedeemReward, recordTravelClaimReward, recordTravelStatusHint, recordStreakStatusHint, normalizedBuddyFirstResult, growthActionRewardText, recordGrowthActionReward };', sandbox);
  return sandbox;
}

test('签到响应金额字段：credit 有值才取，连登奖励只在官方单列时拆出', () => {
  const { checkinRewardFields } = rewardSandbox().api;
  assert.deepEqual(plain(checkinRewardFields({ data: { credit: 100 } })), { credit: 100 });
  assert.deepEqual(plain(checkinRewardFields({ data: { credit: 100, streak_bonus_credit: 1000, streak_days: 7, is_streak_day: true } })), { credit: 100, streakBonusCredit: 1000, streakDays: 7, isStreakDay: true });
  assert.deepEqual(plain(checkinRewardFields({ code: 10001, msg: '今日已签到' })), {});
});

test('签到成功按官方金额记账：有连登奖励时拆成签到与连登两行，已签到与失败不记', async () => {
  const sandbox = rewardSandbox();
  const { recordCheckinReward } = sandbox.api;
  await recordCheckinReward('u1', '2026-12-31', { ok: true, credit: 100 });
  await recordCheckinReward('u1', '2026-12-31', { ok: true, credit: 1100, streakBonusCredit: 1000 });
  await recordCheckinReward('u1', '2026-12-31', { ok: true, already: true, credit: 100 });
  await recordCheckinReward('u1', '2026-12-31', { ok: false, credit: 100 });
  assert.deepEqual(sandbox.__added.map((r) => [r.source, r.amount, r.ref]), [
    ['checkin', 100, 'checkin:2026-12-31'],
    ['checkin', 100, 'checkin:2026-12-31'],
    ['streak', 1000, 'streak-bonus:2026-12-31'],
  ]);
});

test('拉新积分包首次出现只建基线，之后包总额增长只记新增差额', async () => {
  const lots = rewardSandbox().api.referralGrantLots([
    { source: '邀请有礼', packageCode: 'p1', total: 500, expiresAt: 100 },
    { source: '每日赠送', packageCode: 'p2', total: 100, expiresAt: 200 },
  ]);
  assert.deepEqual(plain(lots), [{ key: 'p1|邀请有礼|100', total: 500 }]);
  const calls = [];
  const sandbox = rewardSandbox({
    CREDIT_USAGE_STORE: {
      async addDailyReward(record) { calls.push(record); },
      async trackGrantLots(uid, list) { calls.push({ uid, list }); return { baseline: false, deltas: [{ key: 'p1|邀请有礼|100', amount: 300, total: 800 }] }; },
    },
  });
  await sandbox.api.recordReferralGrantRewards('u1', [{ source: '邀请有礼', packageCode: 'p1', total: 800, expiresAt: 100 }]);
  assert.equal(calls[0].uid, 'u1');
  assert.equal(calls[1].source, 'referral');
  assert.equal(calls[1].amount, 300, '只记新增的 300 而不是整包 800');
  assert.match(calls[1].ref, /^lot:[0-9a-f]{16}:800\.00$/);
});

test('拉新只认拉新权益包，每日签到/旅行/任务发的裂变包不算拉新', () => {
  const lots = rewardSandbox().api.referralGrantLots([
    { source: 'Buddy AI个人国内运营裂变包', packageCode: 'gift', total: 100, expiresAt: 100 },
    { source: 'Buddy AI个人拉新权益包', packageCode: 'invite', total: 1500, expiresAt: 200 },
  ]);
  assert.deepEqual(plain(lots), [{ key: 'invite|Buddy AI个人拉新权益包|200', total: 1500 }]);
});

test('Buddy 旅行收益可从官方积分包补齐：5–10 分 7 天包按创建日归当天，已有记录跳过', async () => {
  const day = new Date(2026, 11, 31, 12, 0, 0, 0).getTime();
  const expiresAt = day + 7 * 24 * 3600 * 1000;
  const segments = [
    { packageCode: 'gift', source: 'Buddy AI个人国内运营裂变包', total: 100, expiresAt: day + 31 * 24 * 3600 * 1000 },
    { packageCode: 'gift', source: 'Buddy AI个人国内运营裂变包', total: 300, expiresAt: day + 7 * 24 * 3600 * 1000 },
    { packageCode: 'gift', source: 'Buddy AI个人国内运营裂变包', total: 6, expiresAt },
  ];
  const sandbox = rewardSandbox();
  const lot = sandbox.api.travelGrantFromSegments(segments, '2026-12-31');
  assert.equal(lot.amount, 6);
  assert.equal(sandbox.api.travelGrantFromSegments(segments, '2026-12-30'), null);
  await sandbox.api.recordTravelGrantRewards('u1', segments);
  assert.deepEqual(sandbox.__added.map((r) => [r.source, r.amount, r.date]), [['travel', 6, '2026-12-31']]);
  const calls = [];
  const existing = rewardSandbox({
    CREDIT_USAGE_STORE: {
      async hasDailyReward() { return true; },
      async addDailyReward(record) { calls.push(record); },
    },
  });
  await existing.api.recordTravelGrantRewards('u1', segments);
  assert.equal(calls.length, 0);
});

test('连登档位兑换与 Buddy 旅行领奖：从自动化 HTTP 响应读取官方发放金额', async () => {
  const sandbox = rewardSandbox();
  const url = (p) => new URL('https://www.workbuddy.cn' + p);
  await sandbox.api.recordStreakRedeemReward('u1', url('/activity/growth/redeem'), { tier: '7d' }, { code: 0, data: { credit_granted: 50 } });
  await sandbox.api.recordStreakRedeemReward('u1', url('/activity/growth/redeem'), { tier: '14d' }, { code: 1, data: { credit_granted: 50 } });
  await sandbox.api.recordTravelClaimReward('u1', url('/activity/growth/buddy/travel/claim'), { code: 0, data: { credit_granted: 5, record_id: 'trip-9' } });
  assert.deepEqual(sandbox.__added.map((r) => [r.source, r.amount, r.ref]), [
    ['streak', 50, 'tier:7d'],
    ['travel', 5, 'trip:trip-9'],
  ]);
  // 领取响应没带金额时回退到最近一次到达态里官方给出的奖励
  const cached = rewardSandbox({ dailyProgressCache: { peek: () => ({ cat: { reward: { credits: 8 } } }), clear: () => {} } });
  await cached.api.recordTravelClaimReward('u1', url('/activity/growth/buddy/travel/claim'), { code: 0, data: {} });
  assert.deepEqual(cached.__added.map((r) => [r.source, r.amount, r.ref]), [['travel', 8, 'trip:2026-12-31']]);
});

test('签到活动状态回填：已签到按官方 daily_credit / today_credit 补记，已有签到记录不重复', async () => {
  const sandbox = rewardSandbox();
  const { checkinStatusRewardFields, recordCheckinStatusReward } = sandbox.api;
  assert.deepEqual(plain(checkinStatusRewardFields({ today_checked_in: true, daily_credit: 100, streak_bonus_credit: 1000, today_credit: 0 })), { checked: true, active: true, dailyCredit: 100, streakBonusCredit: 1000, todayCredit: 0 });
  assert.equal(plain(checkinStatusRewardFields({ today_checked_in: false, active: true, daily_credit: 100 })).checked, false);
  const added = sandbox.__added;
  assert.equal(await recordCheckinStatusReward('u1', '2026-12-31', { checked: true, dailyCredit: 100 }), true);
  assert.equal(await recordCheckinStatusReward('u1', '2026-12-31', { checked: false, dailyCredit: 100 }), false);
  assert.deepEqual(added.map((r) => [r.source, r.amount, r.ref]), [['checkin', 100, 'checkin:2026-12-31']]);
  // 已有签到记录（含当日已记过）时不再补记；国际版只有 today_credit 时扣掉连登部分再记签到
  const calls = [];
  const existing = rewardSandbox({
    CREDIT_USAGE_STORE: {
      async addDailyReward(record) { calls.push(record); },
      async listDailyRewards() { return { u1: [{ key: 'checkin', amount: 100 }] }; },
    },
  });
  assert.equal(await existing.api.recordCheckinStatusReward('u1', '2026-12-31', { checked: true, dailyCredit: 100 }), false);
  assert.equal(calls.length, 0);
  const intl = rewardSandbox();
  await intl.api.recordCheckinStatusReward('u2', '2026-12-31', { checked: true, todayCredit: 30, streakBonusCredit: 0 });
  assert.deepEqual(intl.__added.map((r) => [r.source, r.amount]), [['checkin', 30]]);
});

test('签到活动状态接口：多域名兜底并解析 today_checked_in 与当天积分', async () => {
  const requests = [];
  const sandbox = rewardSandbox({
    checkinEndpointsForToken: () => ['https://www.workbuddy.cn/billing/meter/daily-checkin', 'https://www.codebuddy.cn/billing/meter/daily-checkin'],
    AbortController,
    setTimeout, clearTimeout,
    PROFILE: { region: 'cn', apiHost: 'https://www.workbuddy.cn' },
    CHECKIN_REQUEST_TIMEOUT_MS: 5000,
    fetch: async (url) => {
      requests.push(String(url));
      if (requests.length === 1) return { status: 500, ok: false, text: async () => '{}' };
      return { status: 200, ok: true, text: async () => JSON.stringify({ code: 0, data: { today_checked_in: true, daily_credit: 100, streak_days: 6 } }) };
    },
  });
  const status = await sandbox.api.fetchCheckinActivityStatus('token', { uid: 'u1', domain: 'www.workbuddy.cn' });
  assert.deepEqual(plain(status), { ok: true, checked: true, active: true, dailyCredit: 100 });
  assert.deepEqual(requests, [
    'https://www.workbuddy.cn/billing/meter/checkin-activity-status',
    'https://www.codebuddy.cn/billing/meter/checkin-activity-status',
  ]);
});

test('旅行与连登奖励兜底：status 提示金额在 claim 回执缺字段时仍能记账', async () => {
  const sandbox = rewardSandbox();
  const url = (p) => new URL('https://www.workbuddy.cn' + p);
  sandbox.api.recordTravelStatusHint('u1', { code: 0, data: { state: 'arrived', reward_credit: 7, record_id: 2237800 } });
  await sandbox.api.recordTravelClaimReward('u1', url('/activity/growth/buddy/travel/claim'), { code: 0, data: {} });
  sandbox.api.recordStreakStatusHint('u1', { code: 0, data: { redemption_status: { tiers: [{ tier: '14d', credit: 50 }, { tier: '7d', credit: 0 }] } } });
  await sandbox.api.recordStreakRedeemReward('u1', url('/activity/growth/redeem'), { tier: '14d' }, { code: 0, data: {} });
  assert.deepEqual(sandbox.__added.map((r) => [r.source, r.amount, r.ref]), [
    ['travel', 7, 'trip:2237800'],
    ['streak', 50, 'tier:14d'],
  ]);
});

test('盲盒回执解析：开出的 Buddy 名称与稀有度可展示，盲盒不发积分不记收益', async () => {
  const sandbox = rewardSandbox();
  const url = new URL('https://www.workbuddy.cn/v2/activity/growth/buddy/open');
  const reward = await sandbox.api.recordGrowthActionReward('u1', url, { code: 0, data: { results: [{ instance: { name: '龙焰喵', rarity: 'SSR' } }] } });
  assert.deepEqual(plain(reward), { uid: 'u1', kind: 'gacha', summary: '龙焰喵 · SSR' });
  assert.equal(sandbox.__added.length, 0, '盲盒给的是 Buddy 不是积分');
  assert.equal(await sandbox.api.recordGrowthActionReward('u1', url, { code: 500, data: {} }), null);
  assert.equal(await sandbox.api.recordGrowthActionReward('u1', new URL('https://www.workbuddy.cn/activity/growth/streak'), { code: 0, data: {} }), null);
});

test('抽奖回执带积分时按抽奖收益计入当天，抽奖奖励文本可展示', async () => {
  const sandbox = rewardSandbox();
  const url = new URL('https://www.workbuddy.cn/v2/activity/growth/lottery/draw');
  const reward = await sandbox.api.recordGrowthActionReward('u1', url, { code: 0, requestId: 'r-1', data: { prize_name: '随机积分', credit_granted: 20, record_id: 'draw-1' } });
  assert.equal(reward.kind, 'lottery');
  assert.equal(reward.summary, '随机积分');
  assert.deepEqual(sandbox.__added.map((r) => [r.source, r.amount, r.ref]), [['lottery', 20, 'lottery:draw-1']]);
  assert.equal(sandbox.api.growthActionRewardText('lottery', { credit_granted: 5, energy_granted: 2 }), '5 积分 2 能量');
  const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8');
  const storeSource = fs.readFileSync(path.join(__dirname, '..', 'credit-usage-store.js'), 'utf8');
  assert.ok(injectSource.includes("lottery: { label: '抽奖'") && injectSource.includes("'travel', 'lottery', 'other'"), '抽奖在收益明细里有独立来源与图标');
  assert.ok(storeSource.includes("'checkin', 'streak', 'referral', 'travel', 'lottery', 'other'"), '存储层接受抽奖来源');
});

test('自动化开盲盒与抽奖后把所得写入运行日志并弹出提示', () => {
  assert.ok(daemonSource.includes('onReward: (reward) =>'), '自动化 HTTP 拦截回传所得奖励');
  assert.ok(daemonSource.includes("actionLabel + '获得 ' + reward.summary"), '运行日志与提示展示开出的奖励');
});
test('已领取 Buddy 的业务错误归一成功，其它错误保持原样', () => {
  const { normalizedBuddyFirstResult } = rewardSandbox().api;
  const url = new URL('https://www.workbuddy.cn/activity/growth/buddy/first');
  const already = normalizedBuddyFirstResult(url, false, { code: 400, msg: '奖励已领取' });
  assert.equal(already.ok, true);
  assert.deepEqual(plain(already.json), { code: 0, data: { already: true } });
  assert.equal(normalizedBuddyFirstResult(url, true, { code: 0, data: { buddy: { name: 'x' } } }), null);
  assert.equal(normalizedBuddyFirstResult(url, false, { code: 500, msg: '服务异常' }), null);
});

test('成长进度加载：未解锁 Buddy 且新手任务未接取时自动接取一次再读最新进度', () => {
  assert.ok(daemonSource.includes("acceptGrowthTasks(current, ['first_buddy']"), '自动接取新手 Buddy 任务的接取调用');
  assert.ok(daemonSource.includes('growthAutoAcceptAttempted'), '同一账号当天只尝试一次');
  assert.ok(daemonSource.includes('async function completeFirstBuddyTaskForAccount'), '自动完成新手 Buddy 任务流程');
  assert.ok(daemonSource.includes('activateGrowthAccount(current,') && daemonSource.includes('claimFirstBuddyFlow(current,'), '自动建对话推进任务后领取 Buddy');
  assert.ok(daemonSource.includes('triggerBuddyTravelAfterBuddyClaim();'), '领取 Buddy 后触发派出旅行');
  assert.ok(daemonSource.includes('triggerBuddyTaskCompletion(incompleteBuddyUids)'), '成长进度检测到未完成新手任务时触发自动完成');
  const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8');
  assert.ok(injectSource.includes('slot: \'flow\'') && injectSource.includes('slot: \'summary\''), '今日明细与总积分明细各有独立外挂槽位');
});

test('外挂浮窗支持今日明细/总积分明细与原地切换模式', () => {
  const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8');
  assert.ok(injectSource.includes('window.__wddTipSetMode = function'));
  assert.ok(injectSource.includes('window.__wddTipSetPinned = function'));
  assert.ok(injectSource.includes("kind === 'flow' || kind === 'summary'"));
  assert.ok(injectSource.includes('flowSummaryPopoverHtml()') && injectSource.includes('flowPopoverHtml(account)'));
  const app = fs.readFileSync(path.join(__dirname, '..', 'standalone-app.js'), 'utf8');
  assert.ok(app.includes('window.__wddTipSetPinned = function'));
});
