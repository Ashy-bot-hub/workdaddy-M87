'use strict';

// 签到自动化关闭时，账号卡片不能一直停在「读取中」：没有当天记录的账号显示「未查询」。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

function runInSandbox(code, globals) {
  const sandbox = Object.assign({ Date, Math, Number, String, Object, Array, RegExp, console }, globals || {});
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox;
}

function cardSandbox(automationEnabled) {
  const start = injectSource.indexOf('var CHECKIN_STATES = {');
  const end = injectSource.indexOf('function el(tag, cls, text) {', start);
  assert.ok(start > 0 && end > start, '签到标签切片必须可定位');
  return runInSandbox(injectSource.slice(start, end), {
    CAPS: { checkin: true, growthDaily: true },
    state: { checkinAutomationEnabled: automationEnabled },
    WBS_PROFILE_IS_AI: false,
    CHECKIN_OK_SVG: '<svg data-icon="ok"></svg>',
    CHECKIN_NO_SVG: '<svg data-icon="no"></svg>',
    CHECKIN_LOADING_SVG: '<svg data-icon="loading"></svg>',
    CHECKIN_FAIL_SVG: '<svg data-icon="fail"></svg>',
    CHECKIN_OFF_SVG: '<svg data-icon="off"></svg>',
    escAttr: (value) => String(value == null ? '' : value).replace(/"/g, '&quot;'),
  });
}

test('签到自动化关闭时无记录账号显示未查询 不再永久停在读取中', () => {
  const box = cardSandbox(false);
  const off = box.checkinHtml({});
  assert.match(off, /wbs-checkin-tag off/);
  assert.match(off, /data-icon="off"/);
  assert.match(off, /wbs-checkin-label">未查询</);
  assert.match(off, /title="签到自动化已关闭 只同步当前账号"/);
  assert.match(off, /wbs-checkin-ghost" aria-hidden="true">未查询</, '占位保证宽度不跳');
  assert.doesNotMatch(off, /wbs-checkin-tag loading|wbs-checkin-label">读取中</, '关闭自动化后不能一直转圈');
  assert.match(box.checkinHtml({ checkin: { ok: true } }), /wbs-checkin-tag ok/, '已有当天记录时照常显示已签到');
  assert.match(box.checkinHtml({ checkin: null }), /wbs-checkin-tag pending/, '查过但未签到仍显示未签到');
  assert.match(box.checkinHtml({ authRejected: true }), /wbs-checkin-tag fail/, '不可读凭据仍显示读取失败');
  assert.match(cardSandbox(true).checkinHtml({}), /wbs-checkin-tag loading/, '自动化开启且记录未到时保持读取中');
  assert.ok(injectSource.includes('state.checkinAutomationEnabled = data.checkinAutomationEnabled !== false;'),
    '账号快照渲染时同步签到自动化开关');
});

test('启停或保存签到任务后通知面板重拉账号快照', () => {
  const daemon = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8');
  const bulkStart = daemon.indexOf("p === '/api/automations/bulk'");
  const bulkEnd = daemon.indexOf("p === '/api/ask-mode'", bulkStart);
  const bulk = daemon.slice(bulkStart, bulkEnd);
  assert.ok(bulk.includes('if (action !== \'run\')') && bulk.includes('notifyAccountsUpdated()'),
    '批量启停或删除任务会改变签到自动化开关 必须唤醒账号长轮询');
  assert.ok(bulk.indexOf('wakeAutomationScheduler()') < bulk.indexOf('notifyAccountsUpdated()'),
    '先完成写入与调度再通知');
  const saveStart = daemon.indexOf("if (req.method === 'POST' && p === '/api/automations') {");
  assert.ok(saveStart > 0 && bulkStart > saveStart, '保存接口必须在批量接口之前定位到');
  const save = daemon.slice(saveStart, bulkStart);
  assert.ok(save.includes('writeAutomations(DATA_DIR, allTasks)') && save.includes('notifyAccountsUpdated()'),
    '保存含签到步骤的自建任务也要刷新账号快照');
});

test('未查询标签与悬停说明有完整英文译文', () => {
  const start = injectSource.indexOf('var WBS_I18N_EN = {');
  const end = injectSource.indexOf('function wbsIsBuiltinAutomation(', start);
  assert.ok(start > 0 && end > start, '词典与翻译函数必须在同一段');
  const box = runInSandbox(injectSource.slice(start, end), { navigator: { language: 'en' } });
  const en = (value) => box.wbsTranslateString(value, 'en');
  for (const value of ['未查询', '签到自动化已关闭 只同步当前账号']) {
    assert.doesNotMatch(en(value), /[\u4e00-\u9fff]/, `${value} 必须有英文译文`);
  }
  assert.equal(en('未查询'), 'Not queried');
});
