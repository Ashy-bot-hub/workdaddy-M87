'use strict';
// 账号页数字刷新：借鉴成熟计数器与实时看板动效——easeOutExpo 长尾缓出（快速起步后慢慢落定），
// 入场约 1.12 秒、增量约 0.9 秒；卡片 +N/-N、余额、汇总 +N/-N、总积分只要变化都参与；
// 变化时朝行进方向轻微滑入，落定一次极小缩放脉冲；等宽数字防抖；重绘续播；减弱动效 / 隐藏页直接落终值。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scriptsDir = path.join(__dirname, '..');
const readSource = (name) => fs.readFileSync(path.join(scriptsDir, name), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const injectSource = readSource('inject.js');
const daemonSource = readSource('daemon.js');

function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `找不到 ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `找不到 ${endMarker}`);
  return source.slice(start, end);
}
function fakeNode(tag) {
  const el = { tagName: String(tag || 'div').toUpperCase(), attrs: {}, children: [], _text: '' };
  const classes = new Set();
  el.classList = {
    add(...names) { names.forEach((name) => { if (name) classes.add(name); }); },
    remove(...names) { names.forEach((name) => classes.delete(name)); },
    contains(name) { return classes.has(name); },
  };
  el.setAttribute = (key, value) => { el.attrs[key] = String(value); };
  el.getAttribute = (key) => (Object.prototype.hasOwnProperty.call(el.attrs, key) ? el.attrs[key] : null);
  el.querySelector = (selector) => {
    if (selector === '.wbs-flow-plus') return el._plus || null;
    if (selector === '.wbs-flow-minus') return el._minus || null;
    if (selector === '.wbs-credit-total b') return el._credit || null;
    if (selector === '.wbs-flow-tag[data-flow-kind="today"]') return el._tag || null;
    if (selector === '.wbs-flow-tag[data-flow-kind="summary"]') return el._summary || null;
    if (selector === '#wbs-acct-total') return el._total || null;
    return (el._query && el._query[selector]) || null;
  };
  el.querySelectorAll = (selector) => (selector === '.wbs-card' ? (el._cards || []) : []);
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(value) { el._text = String(value); },
  });
  return el;
}
function flowNumberArg(value) { return Number(String(value).replace(/,/g, '')); }
function formatRewardText(value) {
  const n = Math.round(flowNumberArg(value) * 100) / 100;
  return Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2);
}
function formatCreditText(value) {
  return flowNumberArg(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function buildCard(uid, opts) {
  const card = fakeNode('div');
  card.classList.add('wbs-card');
  card.setAttribute('data-uid', uid);
  const tag = fakeNode('button');
  tag.classList.add('wbs-flow-tag');
  tag.setAttribute('data-flow-kind', 'today');
  tag.setAttribute('data-flow-uid', uid);
  tag.setAttribute('data-flow-reward', String(flowNumberArg(opts.reward)));
  tag.setAttribute('data-flow-used', String(flowNumberArg(opts.used || 0)));
  const plus = fakeNode('b'); plus.classList.add('wbs-flow-plus'); plus.textContent = '+' + formatRewardText(opts.reward);
  tag._plus = plus;
  let minus = null;
  if (flowNumberArg(opts.used) > 0) { minus = fakeNode('b'); minus.classList.add('wbs-flow-minus'); minus.textContent = '-' + formatCreditText(opts.used); }
  tag._minus = minus;
  const creditNum = fakeNode('b'); creditNum.textContent = formatCreditText(opts.credits);
  const ring = fakeNode('span'); ring.classList.add('wbs-daily-streak-label', 'is-ready');
  const ringNum = fakeNode('span'); ringNum.classList.add('wbs-streak-label'); ringNum.textContent = String(opts.days || 0);
  ring._query = { '.wbs-streak-label': ringNum };
  card._tag = tag;
  card._credit = creditNum;
  card._query = { '.wbs-daily-streak-label.is-ready': ring };
  return { card, tag, plus, minus, creditNum, ring, ringNum };
}
function buildSummary(opts) {
  const summary = fakeNode('button');
  summary.classList.add('wbs-flow-tag');
  summary.setAttribute('data-flow-kind', 'summary');
  summary.setAttribute('data-flow-reward', String(flowNumberArg(opts.reward)));
  summary.setAttribute('data-flow-used', String(flowNumberArg(opts.used || 0)));
  const plus = fakeNode('b'); plus.classList.add('wbs-flow-plus'); plus.textContent = '+' + formatRewardText(opts.reward);
  summary._plus = plus;
  let minus = null;
  if (flowNumberArg(opts.used) > 0) { minus = fakeNode('b'); minus.classList.add('wbs-flow-minus'); minus.textContent = '-' + formatCreditText(opts.used); }
  summary._minus = minus;
  const totalEl = fakeNode('strong'); totalEl.textContent = formatCreditText(opts.total);
  return { summary, totalEl, plus, minus };
}
function engineSandbox(overrides) {
  const code = slice(injectSource, 'var flowNumberStates = Object.create(null);', 'function todayRewardItems(account) {');
  const frames = [], timers = [], buildTimers = [];
  const env = { reduced: false, document: { visibilityState: 'visible' } };
  const sandbox = {
    Number, Math, String, Object, Array, RegExp, isFinite, Date, console,
    CAPS: { accounts: true, checkin: true, growthDaily: true },
    PROFILE_ID: 'workbuddy-cn',
    state: { accounts: [], creditSummaryValue: null, open: true, accountRendered: true, entryFxPending: false, entryFxPlayed: false },
    accountsPane: null,
    window: { matchMedia: () => ({ matches: env.reduced }) },
    document: env.document,
    fmtCredits: (value) => Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    fmtReward: (value) => { const n = Math.round(Number(value) * 100) / 100; return Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2); },
    todayRewardTotal: (account) => (Array.isArray(account.todayRewards) ? account.todayRewards : []).reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    usageDetailModels: (account) => ({ used: account && account.todayUsage && account.todayUsage.synced === true ? Number(account.todayUsage.used) || 0 : 0, models: [] }),
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    setBuildTimeout: (fn, ms) => { buildTimers.push({ fn, ms }); return buildTimers.length; },
  };
  if (overrides) Object.assign(sandbox, overrides);
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.playAccountEntryFx = playAccountEntryFx; this.animateFlowTag = animateFlowTag; this.animateFlowTags = animateFlowTags; this.flowNumberStates = flowNumberStates; this.FLOW_ROLL_MS = FLOW_ROLL_MS; this.FLOW_ENTRY_MS = FLOW_ENTRY_MS; this.queueAccountEntryFx = queueAccountEntryFx; this.maybePlayAccountEntryFx = maybePlayAccountEntryFx;', sandbox);
  return { sandbox, frames, timers, buildTimers, env };
}
function stepFrames(frames, now) {
  for (const fn of frames.splice(0)) fn(now);
}
function finishRoll(frames, duration) {
  stepFrames(frames, 0);
  stepFrames(frames, Math.round(duration / 2));
  stepFrames(frames, duration);
}
function wirePane(sandbox, cards, sum) {
  sandbox.accountsPane = {
    classList: { contains: () => false },
    querySelectorAll: (selector) => (selector === '.wbs-card' ? cards.map((dom) => dom.card) : []),
    querySelector: (selector) => {
      if (selector.indexOf('data-flow-kind="summary"') >= 0) return sum ? sum.summary : null;
      if (selector === '#wbs-acct-total') return sum ? sum.totalEl : null;
      return null;
    },
  };
}

test('入场回放：每个数字从 0 用 easeOutExpo 在 1.12 秒内滚到当前值，带滑入与落定脉冲', () => {
  const { sandbox, frames, timers } = engineSandbox();
  sandbox.state.accounts = [{
    uid: 'u1', credits: 1500,
    todayRewards: [{ key: 'checkin', amount: 100 }, { key: 'streak', amount: 1000 }],
    todayUsage: { synced: true, used: 37.5, models: [] },
    activityStreak: { status: 'ready', days: 7 },
  }];
  sandbox.state.creditSummaryValue = 1500;
  const dom = buildCard('u1', { reward: '1,100', used: 37.5, credits: 1500, days: 7 });
  const sum = buildSummary({ reward: '1,594', used: 124.14, total: 1500 });
  wirePane(sandbox, [dom], sum);
  assert.equal(sandbox.FLOW_ROLL_MS, 900, '增量与消耗变化 0.9 秒');   assert.equal(sandbox.FLOW_ENTRY_MS, 1120, '入场回放 1.12 秒，2 秒内完成');
  sandbox.playAccountEntryFx();
  assert.equal(dom.plus.textContent, '+0', '卡片 +N 从 0 起滚');   assert.equal(dom.minus.textContent, '-0.00', '卡片 -N 从 0 起滚');   assert.equal(dom.creditNum.textContent, '0.00', '余额从 0 起滚');
  assert.equal(sum.plus.textContent, '+0', '汇总 +N 从 0 起滚');   assert.equal(sum.minus.textContent, '-0.00', '汇总 -N 从 0 起滚');   assert.equal(sum.totalEl.textContent, '0.00', '总积分从 0 起滚');
  assert.equal(frames.length, 1, '六个数字共用一个 rAF 循环');   assert.ok(dom.tag.classList.contains('is-flow-pop'), '今日标签 +N 起跳弹一下');   assert.ok(!dom.card.classList.contains('wbs-card-enter'), '不做整卡绿色蒙版');
  assert.ok(!dom.ring.classList.contains('is-streak-play'), '连登圆环不做入场动效');   assert.ok(!dom.ring.classList.contains('is-milestone'), '连登圆环不做奖励高亮');   assert.ok(!dom.tag.classList.contains('is-spend-tick'), '入场回放不触发消耗弹跳');
  assert.equal(timers.filter((t) => t.ms === 750).length, 0, '入场不弹消耗');
  for (const el of [dom.plus, dom.minus, dom.creditNum, sum.plus, sum.minus, sum.totalEl]) {
    assert.ok(el.classList.contains('wbs-roll-value'), '数字统一等宽容器类');
    assert.ok(el.classList.contains('is-roll-rise'), '递增时从下方轻微滑入淡入');
  }

  stepFrames(frames, 0);
  stepFrames(frames, 560);
  assert.notEqual(dom.plus.textContent, '+0');   assert.notEqual(dom.plus.textContent, '+1,100', '半程仍是中间值，长尾缓出未落定');   assert.notEqual(dom.minus.textContent, '-37.50');
  assert.notEqual(sum.totalEl.textContent, '1,500.00');
  stepFrames(frames, 1119);
  assert.notEqual(sum.totalEl.textContent, '1,500.00', '1.12 秒前仍在缓出尾段');
  stepFrames(frames, 1120);
  assert.equal(dom.plus.textContent, '+1,100');   assert.equal(dom.minus.textContent, '-37.50');   assert.equal(dom.creditNum.textContent, '1,500.00');
  assert.equal(sum.plus.textContent, '+1,594');   assert.equal(sum.minus.textContent, '-124.14');   assert.equal(sum.totalEl.textContent, '1,500.00');
  assert.equal(frames.length, 0, '动画结束不再排队');   assert.ok(dom.plus.classList.contains('is-roll-settled'), '落定后触发一次极小缩放脉冲');   assert.ok(!dom.plus.classList.contains('is-roll-rise'), '落定时移除滑入类');
});
test('入场回放：没有收益也没有消耗的账号不滚数字，连登圆环保持原样', () => {
  const { sandbox, frames } = engineSandbox();
  sandbox.state.accounts = [{ uid: 'u2', credits: 88, todayRewards: [], activityStreak: { status: 'ready', days: 8 } }];
  const dom = buildCard('u2', { reward: '0', used: 0, credits: 88, days: 8 });
  wirePane(sandbox, [dom], null);
  sandbox.playAccountEntryFx();
  assert.equal(frames.length, 0, '没有收益也没有消耗时不触发滚动');   assert.equal(dom.creditNum.textContent, '88.00');   assert.ok(!dom.tag.classList.contains('is-flow-pop'));
  assert.equal(dom.ringNum.textContent, '8');   assert.ok(!dom.ring.classList.contains('is-streak-play'));
});
test('增量刷新：从原数字用 0.9 秒缓出滚到新数字；没变化的目标不重播；消耗增加弹一下', () => {
  const { sandbox, frames, timers } = engineSandbox();
  const account = {
    uid: 'u3', credits: 600,
    todayRewards: [{ key: 'checkin', amount: 100 }],
    todayUsage: { synced: true, used: 20, models: [] },
  };
  sandbox.state.accounts = [account];
  sandbox.state.creditSummaryValue = 600;
  wirePane(sandbox, [buildCard('u3', { reward: '100', used: 20, credits: 600 })], buildSummary({ reward: '100', used: 20, total: 600 }));
  sandbox.playAccountEntryFx();
  finishRoll(frames, sandbox.FLOW_ENTRY_MS);
  timers.length = 0;
  account.todayUsage = { synced: true, used: 26, models: [] };
  const second = buildCard('u3', { reward: '100', used: 26, credits: 600 });
  const sum2 = buildSummary({ reward: '100', used: 26, total: 600 });
  wirePane(sandbox, [second], sum2);
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(second.minus.textContent, '-20.00', '从原数字 20 起滚');   assert.equal(sum2.minus.textContent, '-20.00', '汇总的 -N 也同步从 20 起滚');   assert.equal(second.plus.textContent, '+100', '没变的 +N 直接是现值');
  assert.equal(second.creditNum.textContent, '600.00');   assert.equal(frames.length, 1, '卡片与汇总的消耗同走一个 rAF 循环，其余不变的数字不滚');   assert.ok(second.tag.classList.contains('is-spend-tick'), '消耗变多时 -N 弹一下');
  assert.equal(timers.filter((t) => t.ms === 750).length, 2, '卡片与汇总的 -N 都弹一下');   assert.ok(second.minus.classList.contains('is-roll-rise'), '数值增加从下方滑入');
  stepFrames(frames, 0);
  stepFrames(frames, 450);
  assert.notEqual(second.minus.textContent, '-20.00');   assert.notEqual(second.minus.textContent, '-26.00', '缓出中段仍是中间值');
  stepFrames(frames, 900);
  assert.equal(second.minus.textContent, '-26.00');   assert.equal(sum2.minus.textContent, '-26.00');

  account.credits = 612;
  sandbox.state.creditSummaryValue = 612;
  const third = buildCard('u3', { reward: '100', used: 26, credits: 612 });
  const sum3 = buildSummary({ reward: '100', used: 26, total: 612 });
  wirePane(sandbox, [third], sum3);
  timers.length = 0;
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(frames.length, 1, '余额与总积分同走一个 rAF 循环，消耗没变不重播');   assert.equal(third.creditNum.textContent, '600.00', '余额从 600 起滚');   assert.equal(sum3.totalEl.textContent, '600.00', '总积分从 600 起滚');
  assert.equal(third.minus.textContent, '-26.00');   assert.ok(!third.tag.classList.contains('is-spend-tick'));
  finishRoll(frames, sandbox.FLOW_ROLL_MS);
  assert.equal(third.creditNum.textContent, '612.00');   assert.equal(sum3.totalEl.textContent, '612.00');
});
test('重绘续播与目标再变：新节点接着跑中间值；完成后不重播；归零后再出现从 0 滚起且从当前值续滚', () => {
  const { sandbox, frames, timers } = engineSandbox();
  const account = {
    uid: 'u4', credits: 200,
    todayRewards: [{ key: 'checkin', amount: 100 }],
    todayUsage: { synced: true, used: 9.5, models: [] },
  };
  sandbox.state.accounts = [account];
  const first = buildCard('u4', { reward: '100', used: 9.5, credits: 200 });
  wirePane(sandbox, [first], null);
  sandbox.playAccountEntryFx();
  stepFrames(frames, 0);
  stepFrames(frames, 560);
  const midText = first.minus.textContent;
  assert.ok(midText !== '-0.00' && midText !== '-9.50', '入场中段是中间值');
  const second = buildCard('u4', { reward: '100', used: 9.5, credits: 200 });
  wirePane(sandbox, [second], null);
  const pendingBefore = frames.length;
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(second.minus.textContent, midText, '新节点接着显示当前中间值，不跳终值也不从头来');   assert.equal(frames.length, pendingBefore, '续播不新开动画');
  stepFrames(frames, 1120);
  assert.equal(second.minus.textContent, '-9.50');   assert.equal(frames.length, 0);

  const third = buildCard('u4', { reward: '100', used: 9.5, credits: 200 });
  wirePane(sandbox, [third], null);
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(frames.length, 0, '已经滚完的相同目标不重播');   assert.equal(third.minus.textContent, '-9.50');

  account.todayUsage = { synced: true, used: 0, models: [] };
  wirePane(sandbox, [buildCard('u4', { reward: '100', used: 0, credits: 200 })], null);
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(sandbox.flowNumberStates['acct:u4|used'].zero, true, '消耗归零后记为 0 基准');

  account.todayUsage = { synced: true, used: 4.25, models: [] };
  const revived = buildCard('u4', { reward: '100', used: 4.25, credits: 200 });
  wirePane(sandbox, [revived], null);
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(revived.minus.textContent, '-0.00', '从 0 基准起滚');   assert.ok(revived.tag.classList.contains('is-spend-tick'), '从 0 出现消耗也弹一下');
  stepFrames(frames, 0);
  stepFrames(frames, 450);
  const midRevived = revived.minus.textContent;
  assert.ok(midRevived !== '-0.00' && midRevived !== '-4.25');
  account.todayUsage = { synced: true, used: 10, models: [] };
  const bumped = buildCard('u4', { reward: '100', used: 10, credits: 200 });
  wirePane(sandbox, [bumped], null);
  sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(bumped.minus.textContent, midRevived, '从当前显示值续滚');
  stepFrames(frames, 0);
  stepFrames(frames, 450);
  const midBumped = bumped.minus.textContent;
  assert.ok(midBumped !== midRevived && midBumped !== '-10.00', '继续滚向新目标');
  stepFrames(frames, 900);
  assert.equal(bumped.minus.textContent, '-10.00');   assert.equal(timers.filter((t) => t.ms === 750).length >= 1, true);
});
test('减弱动态效果或页面隐藏时直接落终值，不排队动画', () => {
  const reduced = engineSandbox();
  reduced.sandbox.state.accounts = [{ uid: 'r1', credits: 320, todayRewards: [{ key: 'checkin', amount: 100 }], todayUsage: { synced: true, used: 12.5, models: [] } }];
  reduced.sandbox.state.creditSummaryValue = 320;
  const dom1 = buildCard('r1', { reward: '100', used: 12.5, credits: 320 });
  wirePane(reduced.sandbox, [dom1], buildSummary({ reward: '100', used: 12.5, total: 320 }));
  reduced.env.reduced = true;
  reduced.sandbox.playAccountEntryFx();
  assert.equal(reduced.frames.length, 0, '减弱动效不启动 rAF');   assert.equal(dom1.plus.textContent, '+100');   assert.equal(dom1.minus.textContent, '-12.50');
  assert.equal(dom1.creditNum.textContent, '320.00');   assert.ok(!dom1.plus.classList.contains('is-roll-rise'));

  const hidden = engineSandbox();
  hidden.sandbox.state.accounts = [{ uid: 'h1', credits: 320, todayRewards: [{ key: 'checkin', amount: 100 }], todayUsage: { synced: true, used: 12.5, models: [] } }];
  hidden.sandbox.state.creditSummaryValue = 320;
  const dom2 = buildCard('h1', { reward: '100', used: 12.5, credits: 320 });
  wirePane(hidden.sandbox, [dom2], null);
  hidden.env.document.visibilityState = 'hidden';
  hidden.sandbox.playAccountEntryFx();
  assert.equal(hidden.frames.length, 0, '后台标签页直接落终值');   assert.equal(dom2.minus.textContent, '-12.50');
});
test('首次进入只播一次，积分增减仍会再次滚动', () => {
  const { sandbox, frames, buildTimers } = engineSandbox();
  const account = { uid: 'e1', credits: 500, todayRewards: [{ key: 'checkin', amount: 100 }], todayUsage: { synced: true, used: 20, models: [] } };
  sandbox.state.accounts = [account]; sandbox.state.creditSummaryValue = 500; const dom = buildCard('e1', { reward: '100', used: 20, credits: 500 });
  wirePane(sandbox, [dom], null); sandbox.accountsPane.classList = { contains: (n) => n === 'active' };
  sandbox.queueAccountEntryFx(0); buildTimers.splice(0).forEach((t) => t.fn());
  assert.equal(sandbox.state.entryFxPlayed, true); assert.equal(dom.creditNum.textContent, '0.00'); finishRoll(frames, sandbox.FLOW_ENTRY_MS);
  sandbox.queueAccountEntryFx(0); assert.equal(sandbox.state.entryFxPending, false); assert.equal(frames.length, 0);
  account.credits = 560; sandbox.state.creditSummaryValue = 560; const up = buildCard('e1', { reward: '100', used: 20, credits: 560 }); wirePane(sandbox, [up], null); sandbox.animateFlowTags(sandbox.accountsPane);
  assert.equal(up.creditNum.textContent, '500.00'); finishRoll(frames, sandbox.FLOW_ROLL_MS); assert.equal(up.creditNum.textContent, '560.00');
  account.credits = 487.5; account.todayUsage = { synced: true, used: 32.5, models: [] }; sandbox.state.creditSummaryValue = 487.5; const down = buildCard('e1', { reward: '100', used: 32.5, credits: 487.5 }); wirePane(sandbox, [down], null); sandbox.animateFlowTags(sandbox.accountsPane);
  assert.ok(down.tag.classList.contains('is-spend-tick')); assert.equal(down.creditNum.textContent, '560.00'); finishRoll(frames, sandbox.FLOW_ROLL_MS); assert.equal(down.creditNum.textContent, '487.50'); assert.equal(down.minus.textContent, '-32.50');
});
test('退出重进不重播：只滚相对上次展示值变化的数字，签到积分与消耗变化同理', () => {
  const store = { data: {}, getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }, setItem(k, v) { this.data[k] = String(v); } };
  const build = (acc) => {
    const reward = acc.todayRewards.reduce((sum, item) => sum + item.amount, 0), used = acc.todayUsage.used;
    const s = engineSandbox({ localStorage: store, todayAllRewards: () => ({ items: [], accounts: 1, total: reward }), spendSummaryTotals: () => ({ accounts: 1, models: [], total: used }) });
    s.sandbox.state.accounts = [JSON.parse(JSON.stringify(acc))]; s.sandbox.state.creditSummaryValue = acc.credits;
    const dom = buildCard(acc.uid, { reward: String(reward), used, credits: acc.credits });
    const sum = buildSummary({ reward: String(reward), used, total: acc.credits });
    wirePane(s.sandbox, [dom], sum);
    s.sandbox.accountsPane.classList = { contains: (name) => name === 'active' };
    return { ...s, dom, sum };
  };
  const base = () => ({ uid: 'k1', credits: 500, todayRewards: [{ key: 'checkin', amount: 100 }], todayUsage: { synced: true, used: 20, models: [] } });
  const first = build(base());
  first.sandbox.playAccountEntryFx();
  assert.equal(first.frames.length, 1); finishRoll(first.frames, first.sandbox.FLOW_ENTRY_MS);
  const saved = JSON.parse(store.data['workbabby.account.flowSeen.workbuddy-cn']).values;
  assert.deepEqual([saved['credits:k1'], saved['acct:k1|reward'], saved['acct:k1|used'], saved.total], [500, 100, 20, 500], '首次打开后记录已展示值');
  const again = build(base());
  again.sandbox.playAccountEntryFx();
  assert.equal(again.frames.length, 0, '数值没变时退出重进不重播');   assert.equal(again.dom.creditNum.textContent, '500.00');
  const checked = base(); checked.credits = 600; checked.todayRewards.push({ key: 'streak', amount: 100 });
  const plus = build(checked);
  plus.sandbox.playAccountEntryFx();
  assert.equal(plus.frames.length, 1);   assert.deepEqual([plus.dom.plus.textContent, plus.dom.creditNum.textContent, plus.sum.totalEl.textContent], ['+100', '500.00', '500.00'], '变化的数字从上次展示值起滚');   assert.equal(plus.dom.minus.textContent, '-20.00', '消耗未变不参与滚动');
  assert.ok(!plus.dom.minus.classList.contains('is-roll-rise'), '未变化数字不滑入');   assert.ok(plus.dom.tag.classList.contains('is-flow-pop'), '收益增加弹一下');
  finishRoll(plus.frames, plus.sandbox.FLOW_ROLL_MS);
  assert.deepEqual([plus.dom.plus.textContent, plus.dom.creditNum.textContent, plus.sum.totalEl.textContent], ['+200', '600.00', '600.00']);   assert.equal(JSON.parse(store.data['workbabby.account.flowSeen.workbuddy-cn']).values['credits:k1'], 600, '看过的新值写回快照');
  const settled = build(checked);
  settled.sandbox.playAccountEntryFx();
  assert.equal(settled.frames.length, 0, '看到过的新值再重进不重播');
  const spent = JSON.parse(JSON.stringify(checked)); spent.todayUsage = { synced: true, used: 26, models: [] };
  const after = build(spent);
  after.sandbox.playAccountEntryFx();
  assert.equal(after.frames.length, 1);   assert.deepEqual([after.dom.minus.textContent, after.dom.plus.textContent, after.dom.creditNum.textContent], ['-20.00', '+200', '600.00'], '消耗变化只滚 -N');   assert.ok(after.dom.tag.classList.contains('is-spend-tick'), '消耗增加弹一下');
  finishRoll(after.frames, after.sandbox.FLOW_ROLL_MS);
  assert.equal(after.dom.minus.textContent, '-26.00');
});
test('接线与样式：所有变化字段走长尾缓出滚动，主题浮窗联动已就位', () => {
  assert.match(injectSource, /rollNumberValue\(total, 'total', nextTotal, fmtCredits\)/, '总积分变化走滚动');   assert.match(injectSource, /rollNumberValue\(plus, base \+ '\|reward', Math\.max\(0, reward\)/, '卡片与汇总 +N 走滚动');   assert.match(injectSource, /rollNumberValue\(minus, base \+ '\|used', used/, '卡片与汇总 -N 走滚动');
  assert.match(injectSource, /rollNumberValue\(numEl, 'credits:' \+ uid, credits, fmtCredits/, '余额走滚动');   assert.match(injectSource, /primeNumberBaseline\(base \+ '\|used', 0\)/, '入场从 0 基准起滚');   assert.match(injectSource, /var FLOW_ROLL_MS = 900;/, '增量 0.9 秒');
  assert.match(injectSource, /var FLOW_ENTRY_MS = 1120;/, '入场 1.12 秒');
  assert.match(injectSource, /if \(Math\.abs\(prev - to\) < 0\.0049\) continue;/, '跨会话只挑相对上次展示值变化的数字');
  assert.match(injectSource, /localStorage\.setItem\(flowSeenStorageKey\(\), JSON\.stringify\(\{ v: 1, values: values, savedAt: Date\.now\(\) \}\)\)/, '已展示值写入本地快照');   assert.match(injectSource, /function flowEaseOutExpo\(t\) \{\s*return t >= 1 \? 1 : 1 - Math\.pow\(2, -10 \* t\);/, 'easeOutExpo 长尾缓出');   assert.match(injectSource, /if \(flowMotionReduced\(\) \|\| flowTabHidden\(\) \|\| typeof requestAnimationFrame !== 'function'/, '减弱动效与隐藏页直接落终值');
  assert.match(injectSource, /if \(flowNumberStates\[rec\.key \|\| key\] !== rec\) \{ rec\.running = false; continue; \}/, '被替换的旧记录停止滚动');   assert.match(injectSource, /flowRollWrite\(rec, format\(rec\.running \? rec\.shown : to\)\);/, '重绘后接上当前中间值');   assert.match(injectSource, /if \(rec\.lastText === text && rec\.el\.__wbsRollText === text\) return;/, '格式化文本没变不写 DOM');
  assert.match(injectSource, /new Intl\.NumberFormat\('en-US', \{ minimumFractionDigits: 2, maximumFractionDigits: 2 \}\)/, '金额格式化缓存 Intl 实例');   assert.match(injectSource, /flowRollClass\(el, to > from \? 'is-roll-rise' : 'is-roll-fall', 520\)/, '按方向滑入');   assert.match(injectSource, /flowRollClass\(rec\.el, 'is-roll-settled', 360\)/, '落定缩放脉冲');
  assert.match(injectSource, /if \(newlyOpened && CAPS\.accounts\) queueAccountEntryFx\(0\);/, '打开面板只排队首次入场回放');   assert.match(injectSource, /if \(name === 'account' && !wasAccountActive && CAPS\.accounts\) queueAccountEntryFx\(0\);/, '切回账号页同样只走首次排队');   assert.match(injectSource, /function queueAccountEntryFx\(delay\) \{\s*if \(state\.entryFxPlayed\) return;\s*state\.entryFxPending = true;/, '播过一次后不再排队');
  assert.match(injectSource, /if \(!state\.entryFxPending \|\| state\.entryFxPlayed\) return;/, '已播放不再重播');   assert.match(injectSource, /api\('\/api\/accounts\/usage'\)/, '面板轮询今日消耗快照');   assert.match(injectSource, /setBuildInterval\(refreshLiveUsage, 3000\);/, '停留账号页每 3 秒刷新消耗');
  assert.match(injectSource, /if \(liveUsageSignature\(next\) === liveUsageSignature\(account\.todayUsage\)\) return;/, '数值没变不重绘');
  const daemonRoute = slice(daemonSource, "if (req.method === 'GET' && p === '/api/accounts/usage') {", "if (req.method === 'GET' && p === '/api/accounts/watch') {");
  assert.match(daemonRoute, /CREDIT_USAGE_STORE\.listDailyUsage\(accounts\.map\(\(account\) => account\.uid\), today\)/, '返回本地今日用量快照');   assert.match(daemonRoute, /await syncCurrentCreditUsage\(currentUid, tk\)/, '顺手按既有节流同步当前账号账单');
  for (const removed of ['wbs-card-enter', 'animateStreakEntry', 'is-streak-play', 'is-milestone', 'wbs-streak-float', 'wbs-flow-streak', 'wbs-root .wbs-stat-roll', 'rollNumberText(']) {
    assert.ok(!injectSource.includes(removed), `已移除：${removed}`);
  }
  assert.match(injectSource, /'\.wbs-flow-tag\{display:inline-flex;[^']*padding:0;border:1px solid transparent;border-radius:999px;background:transparent;/, '今日标签无胶囊底色');   assert.ok(!injectSource.includes('.wbs-flow-tag:hover,.wbs-flow-tag[aria-expanded="true"]'), '悬浮与展开态也不加底色');   assert.ok(!injectSource.includes('.wbs-flow-tag:not(:where'), '深色主题不再给今日标签补白色底');
  assert.match(injectSource, /'\.wbs-roll-value\{display:inline-block;font-variant-numeric:tabular-nums;transform-origin:center;will-change:transform\}'/);   assert.match(injectSource, /'\.wbs-roll-value\.is-roll-rise\{animation:wbs-roll-rise \.46s cubic-bezier\(\.22,1,\.36,1\)\}'/);   assert.match(injectSource, /@keyframes wbs-roll-settle\{0%\{transform:scale\(1\)\}45%\{transform:scale\(1\.05\)\}100%\{transform:scale\(1\)\}\}/);
  assert.match(injectSource, /'\.wbs-flow-tag\.is-flow-pop \.wbs-flow-plus\{animation:wbs-flow-plus-pop \.6s/);   assert.match(injectSource, /'\.wbs-flow-tag\.is-spend-tick \.wbs-flow-minus\{animation:wbs-flow-minus-pop \.5s/);   assert.match(injectSource, /prefers-reduced-motion:reduce\)\{[\s\S]*?\.wbs-flow-tag\.is-flow-pop \.wbs-flow-plus,\.wbs-flow-tag\.is-spend-tick \.wbs-flow-minus,\.wbs-roll-value\.is-roll-rise,\.wbs-roll-value\.is-roll-fall,\.wbs-roll-value\.is-roll-settled\{animation:none!important\}/, '减少动效时关闭数字动效');
  // 四个浮窗跟随主题色 + 成长计划 Buddy 上色
  assert.match(injectSource, /':is\(\.wbs-status-popover,\.wbs-account-note-popover,\.wbs-credit-summary-popover\)\{--wbs-pop-accent:var\(--wb-button-primary-bg,var\(--wbs-credit-theme-color,var\(--wbs-theme-accent,var\(--wbs-primary\)\)\)\)\}'/);   assert.match(injectSource, /html body :is\(\.wbs-status-popover\.is-flow,\.wbs-status-popover\.is-daily,\.wbs-account-note-popover,\.wbs-credit-summary-popover\)\{border-color:color-mix\(in srgb,var\(--wbs-pop-accent\)/, '四个浮窗边框与顶栏跟随主题色');   assert.match(injectSource, /'\.wbs-credit-summary-popover \.wbs-credit-summary-icon\{color:var\(--wbs-pop-accent\)\}'/, '积分到期分布图标跟随主题色');
  assert.match(injectSource, /'\.wbs-credit-summary-popover \.wbs-credit-summary-row\+\.wbs-credit-summary-row\{border-top-color:color-mix\(in srgb,var\(--wbs-pop-accent\) 16%/, '积分到期分布分隔线跟随主题色');   assert.match(injectSource, /'\.wbs-credit-summary-popover \.wbs-credit-summary-track\{background:color-mix\(in srgb,var\(--wbs-pop-accent\) 10%/, '积分到期分布轨道跟随主题色');   assert.match(injectSource, /'\.wbs-status-popover\.is-flow \.wbs-flow-ico\{color:var\(--wbs-pop-accent\);background:color-mix\(in srgb,var\(--wbs-pop-accent\) 14%,transparent\)\}'/, '今日明细图标跟随主题色');
  assert.match(injectSource, /'\.wbs-status-popover\.is-daily \.wbs-daily-detail\.cat-row \.wbs-buddy-ico\{color:var\(--wbs-pop-accent\)\}'/, '成长计划 Buddy 图标上色');   assert.match(injectSource, /'\.wbs-status-popover\.is-daily \.wbs-daily-detail\.cat-row>span:not\(\.wbs-buddy-ico\)\{color:color-mix\(in srgb,var\(--wbs-pop-accent\) 78%/, '成长计划 Buddy 文字上色');   assert.match(injectSource, /'\.wbs-account-note-popover \.wbs-account-note-head \.wbs-icon-btn\{background:color-mix\(in srgb,var\(--wbs-pop-accent\) 12%,transparent\);color:var\(--wbs-pop-accent\)\}'/, '账号备注关闭按钮跟随主题色');
  assert.match(injectSource, /'html body \.wbs-account-note-footer \.primary:not\(:disabled\)\{background:var\(--wbs-pop-accent\);border-color:var\(--wbs-pop-accent\)/, '账号备注保存按钮跟随主题色');   assert.match(injectSource, /@media \(max-width:640px\)\{\.wbs-status-popover\.is-rate-limit\{width:calc\(100vw - 16px\)\}\}/, '窄窗单账号模型限流浮窗贴左右两边');   assert.doesNotMatch(injectSource, /@media \(max-width:640px\)\{[^}]*is-rate-limit-summary/, '汇总浮窗不随窄窗拉满留白，按自身 340 宽度并被 max-width 限幅');
  assert.match(injectSource, /function applyStandaloneThemeNow\(\) \{[\s\S]{0,300}?window\.__wddApplyTheme\(payload\)/, '面板切换主题后立即应用不等轮询');
});
