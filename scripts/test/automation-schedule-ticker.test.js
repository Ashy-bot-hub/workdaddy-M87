'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const automation = require('../automation.js');

automation.configureAutomationRuntime({ version: 'test', profileId: 'workbuddy-cn', platform: process.platform });
const local = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi, 0, 0).getTime();
const pad = (n) => String(n).padStart(2, '0');
const slotOf = (y, m, d, h, mi) => `${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}`;
const task = (id, schedule, extra = {}) => automation.validateTask({
  schemaVersion: 3, id, name: id, enabled: true, updatedAt: local(2026, 11, 1, 0, 0), schedule,
  trigger: { type: 'manual', oncePerNavigation: true }, variables: {}, steps: [{ op: 'log.write', message: 'ok', params: {} }],
  ...extra,
});
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wbs-sched-'));
const readMarks = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'automation-schedule-state.json'), 'utf8'));

test('默认不补跑：过槽位只标记错过，nextDueAt 指向下一槽位', () => {
  const dir = tmpDir();
  const t = task('daily-missed', { type: 'daily', time: '05:00' });
  const ticker = automation.createScheduleTicker(dir);
  const now = local(2026, 12, 31, 8, 3);
  const events = [];
  ticker([t], (item, event) => events.push([item.id, event]), () => false, now);
  assert.equal(events.length, 0);
  assert.equal(ticker.scheduleStates([t], now)[t.id].state, 'missed');
  assert.equal(ticker.nextDueAt([t], now), local(2027, 1, 1, 5, 0));
});

test('catchUp:true 当天过点补跑一次并写入槽位，重启同分钟不重复，次日正常触发', () => {
  const dir = tmpDir();
  const t = task('daily-catchup', { type: 'daily', time: '05:00', catchUp: true });
  const slot = slotOf(2026, 12, 31, 5, 0);
  const now = local(2026, 12, 31, 8, 3);
  const ticker = automation.createScheduleTicker(dir);
  const events = [];
  ticker([t], (item, event) => events.push([item.id, event]), () => false, now);
  assert.deepEqual(events, [[t.id, { type: 'schedule', source: 'daily', catchUp: true, scheduledSlot: slot }]]);
  assert.equal(readMarks(dir)[t.id], slot);
  assert.equal(ticker.scheduleStates([t], now)[t.id], undefined);
  const events2 = [];
  automation.createScheduleTicker(dir)([t], (item, event) => events2.push([item.id, event]), () => false, now);
  assert.equal(events2.length, 0, '重启后同日不重复补跑');
  const nextDay = local(2027, 1, 1, 5, 0);
  const events3 = [];
  ticker([t], (item, event) => events3.push([item.id, event]), () => false, nextDay);
  assert.equal(events3.length, 1);
  assert.deepEqual(events3[0][1], { type: 'schedule', source: 'daily' });
});

test('槽位之后新建或修改的任务不追溯，返回 undefined 也不补跑', () => {
  const dir = tmpDir();
  const now = local(2026, 12, 31, 8, 3);
  const t = task('daily-late', { type: 'daily', time: '05:00', catchUp: true }, { updatedAt: local(2026, 12, 31, 6, 0) });
  const ticker = automation.createScheduleTicker(dir);
  const events = [];
  ticker([t], (item, event) => events.push(event), () => false, now);
  assert.equal(events.length, 0);
  assert.equal(ticker.scheduleStates([t], now)[t.id], undefined);
});

test('weekly 非匹配日、monthly 无该日与 once/interval 不参与补跑，校验拒绝非法 catchUp', () => {
  const dir = tmpDir();
  const now = local(2026, 4, 30, 10, 0); // 2026-04-30 周四，无 31 日
  const weekly = task('weekly-one', { type: 'weekly', days: [1], time: '05:00', catchUp: true }, { updatedAt: local(2026, 4, 1, 0, 0) });
  const monthly = task('monthly-31', { type: 'monthly', day: 31, time: '05:00', catchUp: true }, { updatedAt: local(2026, 4, 1, 0, 0) });
  const once = task('once-task', { type: 'once', at: '2026-04-30T05:00' }, { updatedAt: local(2026, 4, 1, 0, 0) });
  const daily = task('daily-check', { type: 'daily', time: '05:00', catchUp: true }, { updatedAt: local(2026, 4, 1, 0, 0) });
  const ticker = automation.createScheduleTicker(dir);
  const events = [];
  ticker([weekly, monthly, once], (item, event) => events.push([item.id, event]), () => false, now);
  assert.equal(events.length, 0, '非匹配日不补跑');
  assert.deepEqual(Object.keys(ticker.scheduleStates([weekly, monthly, once, daily], now)), [daily.id]);
  assert.throws(() => automation.validateSchedule({ type: 'once', at: '2026-04-30T05:00', catchUp: true }), /错过补跑只支持/);
  assert.throws(() => automation.validateSchedule({ type: 'daily', time: '05:00', catchUp: 'yes' }), /补跑设置必须是布尔值/);
});

test('x-workbabby-no-catchup 强制关闭补跑，只显示错过', () => {
  const dir = tmpDir();
  const now = local(2026, 12, 31, 8, 3);
  const t = task('daily-skip', { type: 'daily', time: '05:00', catchUp: true, 'x-workbabby-no-catchup': true });
  const ticker = automation.createScheduleTicker(dir);
  const events = [];
  ticker([t], (item, event) => events.push(event), () => false, now);
  assert.equal(events.length, 0);
  assert.equal(ticker.scheduleStates([t], now)[t.id].state, 'missed');
});

test('两条任务同日错过按槽位串行补跑，前一条运行中后一条保持待补跑', () => {
  const dir = tmpDir();
  const now = local(2026, 12, 31, 8, 3);
  const first = task('daily-a', { type: 'daily', time: '05:00', catchUp: true });
  const second = task('daily-b', { type: 'daily', time: '05:40', catchUp: true });
  const ticker = automation.createScheduleTicker(dir);
  const running = new Set();
  const events = [];
  const start = (item, event) => { events.push([item.id, event]); running.add(item.id); };
  ticker([second, first], start, (id) => running.has(id), now);
  assert.deepEqual(events.map((item) => item[0]), ['daily-a'], '只启动最早的槽位');
  assert.equal(ticker.scheduleStates([first, second], now)[second.id].state, 'pending');
  assert.equal(ticker.nextDueAt([first, second], now), now + 1000);
  ticker([first, second], start, (id) => running.has(id), now);
  assert.equal(events.length, 1, '前一条运行中不启动后一条');
  running.clear();
  ticker([first, second], start, (id) => running.has(id), now);
  assert.deepEqual(events.map((item) => item[0]), ['daily-a', 'daily-b']);
  assert.equal(events[1][1].scheduledSlot, slotOf(2026, 12, 31, 5, 40));
});

test('补跑时任务正在运行则消费槽位跳过，不再补跑', () => {
  const dir = tmpDir();
  const now = local(2026, 12, 31, 8, 3);
  const t = task('daily-busy', { type: 'daily', time: '05:00', catchUp: true });
  const ticker = automation.createScheduleTicker(dir);
  const events = [];
  ticker([t], (item, event) => events.push(event), () => true, now);
  assert.equal(events.length, 0);
  assert.equal(readMarks(dir)[t.id], slotOf(2026, 12, 31, 5, 0));
  assert.equal(ticker.scheduleStates([t], now)[t.id], undefined);
});

test('状态文件写入失败不消费槽位不派发，损坏文件容错并回调', () => {
  const blocker = path.join(tmpDir(), 'not-a-dir');
  fs.writeFileSync(blocker, 'x');
  const t = task('daily-io', { type: 'daily', time: '05:00', catchUp: true });
  const now = local(2026, 12, 31, 8, 3);
  let ioErrors = 0;
  const ticker = automation.createScheduleTicker(blocker, { onStateError: () => { ioErrors += 1; } });
  const events = [];
  ticker([t], (item, event) => events.push(event), () => false, now);
  assert.equal(events.length, 0, '写盘失败不派发');
  assert.ok(ioErrors >= 1, '写盘失败回调 onStateError');
  assert.ok(ticker.nextDueAt([t], now) >= now + 1000, '写盘失败后退避而不是每秒重试');

  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'automation-schedule-state.json'), '{bad json');
  let errorSeen = null;
  const okTicker = automation.createScheduleTicker(dir, { onStateError: (error) => { errorSeen = error; } });
  const events2 = [];
  okTicker([t], (item, event) => events2.push(event), () => false, now);
  assert.ok(errorSeen, '损坏状态文件回调错误');
  assert.equal(events2.length, 1);
});
