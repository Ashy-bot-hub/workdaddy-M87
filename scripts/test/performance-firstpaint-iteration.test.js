'use strict';

// 首屏性能迭代守卫：非首屏初始化推迟到空闲切片，首交互/切页签立即按序冲刷；
// 首屏关键账号请求优先，更新检查/探索/会话模块/睡眠/免打扰/通知等后台请求延后；
// 独立应用引导脚本解析后立即展开面板，不再等 DOMContentLoaded 与 30ms 定时器。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const injectSource = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const app = require('../standalone-app.js');

function between(from, to) {
  const start = injectSource.indexOf(from);
  assert.ok(start >= 0, '找不到起点: ' + from);
  const end = injectSource.indexOf(to, start + from.length);
  assert.ok(end > start, '找不到终点: ' + to);
  return injectSource.slice(start, end);
}

function schedulerSource() {
  return between('    // ===== 首屏延迟初始化队列 =====', '    // 会话用量：数据来自官方 ConversationController 的 messageStore，');
}

function schedulerSandbox(overrides) {
  const timers = [];
  const cleared = [];
  const ric = [];
  const cancelled = [];
  const listeners = { pointerdown: [], keydown: [] };
  const disposers = [];
  const sandbox = Object.assign({
    Date, Math,
    setTimeout(fn, ms) { timers.push({ fn, ms, id: timers.length + 1 }); return timers.length; },
    clearTimeout(id) { cleared.push(id); },
    document: {
      addEventListener(type, fn, capture) { (listeners[type] = listeners[type] || []).push({ fn, capture }); },
      removeEventListener(type, fn) {
        if (!listeners[type]) return;
        listeners[type] = listeners[type].filter((item) => item.fn !== fn);
      },
    },
    registerDisposer(fn) { disposers.push(fn); },
  }, overrides || {});
  vm.createContext(sandbox);
  vm.runInContext(schedulerSource() + '\nthis.api = { wbsIdleTask, wbsIdleFlushNow, wbsIdleKick };', sandbox);
  return { sandbox, timers, cleared, ric, cancelled, listeners, disposers };
}

test('空闲队列：无 requestIdleCallback 时 200ms 回退，任务按序执行且单个异常不阻断', () => {
  const { sandbox, timers } = schedulerSandbox();
  const order = [];
  sandbox.api.wbsIdleTask('a', () => order.push('a'));
  sandbox.api.wbsIdleTask('b', () => { order.push('b'); throw new Error('boom'); });
  sandbox.api.wbsIdleTask('c', () => order.push('c'));
  assert.deepEqual(order, [], '登记任务不得同步执行');
  assert.equal(timers.length, 1, '多个任务合并到一次空闲调度');
  assert.equal(timers[0].ms, 200, '无 requestIdleCallback 时按 200ms 回退');
  timers.shift().fn();
  assert.deepEqual(order, ['a', 'b', 'c'], '顺序执行且异常任务不阻断后续');
});

test('空闲队列：优先 requestIdleCallback 并带 600ms 超时，空闲回调内继续分片', () => {
  const { sandbox, ric, timers } = schedulerSandbox({
    requestIdleCallback(fn, options) { ric.push({ fn, options }); return ric.length; },
    cancelIdleCallback(id) { this.cancelledId = id; },
  });
  const order = [];
  sandbox.api.wbsIdleTask('a', () => order.push('a'));
  sandbox.api.wbsIdleTask('b', () => order.push('b'));
  assert.equal(timers.length, 0, '支持 requestIdleCallback 时不再走 setTimeout 回退');
  assert.equal(ric.length, 1);
  assert.equal(ric[0].options.timeout, 600);
  ric[0].fn({ timeRemaining: () => 20, didTimeout: false });
  assert.deepEqual(order, ['a', 'b']);
});

test('首次交互立即按序冲刷剩余任务并摘除一次性监听', () => {
  const { sandbox, listeners, cleared, timers } = schedulerSandbox();
  const order = [];
  sandbox.api.wbsIdleTask('x', () => order.push('x'));
  sandbox.api.wbsIdleTask('y', () => order.push('y'));
  assert.equal(listeners.pointerdown.length, 1, '挂载 pointerdown 捕获唤醒');
  assert.equal(listeners.keydown.length, 1, '挂载 keydown 捕获唤醒');
  listeners.pointerdown[0].fn({ type: 'pointerdown' });
  assert.deepEqual(order, ['x', 'y'], '首次交互同步补齐剩余初始化');
  assert.equal(timers.length, 1);
  assert.ok(cleared.length >= 1, '冲刷时取消已排期的回退定时器');
  assert.equal(listeners.pointerdown.length, 0, '唤醒后摘除 pointerdown');
  assert.equal(listeners.keydown.length, 0, '唤醒后摘除 keydown');
  listeners.pointerdown.shift();
});

test('延迟任务覆盖非首屏初始化，首屏同步路径不再启动它们', () => {
  for (const marker of [
    "wbsIdleTask('usage-sync'",
    "wbsIdleTask('toast-poll'",
    "wbsIdleTask('host-dom-wiring'",
    "wbsIdleTask('modern-queue-warm'",
    "wbsIdleTask('avatar-first'",
    "wbsIdleTask('widget-iframe-bg'",
    "wbsIdleTask('session-dirty-current'",
    "wbsIdleTask('session-dirty-monitor'",
    "wbsIdleTask('sleep-state'",
    "wbsIdleTask('no-disturb'",
    "wbsIdleTask('copy-notice'",
    "wbsIdleTask('model-rate-limit-observer'",
    "wbsIdleTask('host-feature-init'",
    "wbsIdleTask('sidebar-groups'",
    "wbsIdleTask('update-check'",
  ]) assert.ok(injectSource.includes(marker), '缺少延迟任务: ' + marker);
  assert.ok(!injectSource.includes('setBuildTimeout(syncConversationUsage, 120);'), '会话用量首拍不再走 120ms 同步定时器');
  assert.ok(!injectSource.includes('var toastPollTimer = setInterval(pollDaemonToasts, 1200);'), '通知轮询不再启动即建定时器');
  assert.doesNotMatch(injectSource, /^    syncSleepState\(\);$/m, '睡眠状态同步移入空闲队列');
  assert.ok(!injectSource.includes('    setBuildTimeout(syncNoDisturb, 1200);'), '免打扰首查移入空闲队列');
  assert.ok(!injectSource.includes('      var stopSidebarGroups = sidebarGroups.start();'), '侧边栏分组启动移入空闲队列');
  assert.ok(!injectSource.includes('    api(\'/api/current\').then(function (current) {\n      sessionDirtyUid ='), '启动 /api/current 移入空闲队列');
  const wiring = between("wbsIdleTask('host-dom-wiring'", "wbsIdleTask('modern-queue-warm'");
  assert.ok(wiring.includes('syncThemeAuditRoot();') && wiring.includes('watchRow();') && wiring.includes('watchSend();'), '宿主 DOM 监听延后接线');
  assert.ok(wiring.includes('bodyObserver = new MutationObserver(scheduleDomChange);'), 'body MutationObserver 延后挂载');
  assert.ok(wiring.includes('syncStash(); // 初始检查') && wiring.includes('scheduleForkButtons();'), '首屏暂存与分支扫描延后');
  const feature = between("wbsIdleTask('host-feature-init'", '// 侧边栏索引分组');
  assert.ok(feature.includes('ensureAutoContinueMonitor()') && feature.includes('applyThemeButtonColors()'), '宿主特性初始化延后');
  assert.ok(feature.includes('if (!state.open)') && feature.includes('syncSessionModule()') && feature.includes('acCheckPromptOnOpen()'), '面板已开时不重复同步会话模块');
});

test('首屏请求优先级：账号刷新同步发出，更新/探索/事件/令牌刷新/会话模块全部延后', () => {
  const setOpen = between('    function setOpen(open, options) {', '    function setupFabDrag() {');
  assert.ok(setOpen.includes('var panelRefresh = refresh();'), '首屏账号刷新仍同步发起');
  for (const marker of [
    "wbsIdleTask('open-usage-active'",
    "wbsIdleTask('open-automation-discovery'",
    "wbsIdleTask('open-automation-event'",
    "wbsIdleTask('open-refresh-tokens'",
    "wbsIdleTask('open-update-check'",
    "wbsIdleTask('open-host-sync'",
  ]) assert.ok(setOpen.includes(marker), '打开面板的非关键请求应延后: ' + marker);
  assert.ok(setOpen.indexOf('var panelRefresh = refresh();') < setOpen.indexOf("wbsIdleTask('open-update-check'"), '关键刷新先于延后更新检查');
  assert.match(setOpen, /if \(newlyOpened\) \{\s*refreshSessionsSilently\(\);\s*wbsIdleTask\('open-usage-active'/);
  assert.ok(setOpen.includes("if (!alive || !state.open) return;\n            try { preloadAutomationDiscovery()"), '探索预取只在仍打开时空闲执行');
  const refresh = between('    function refresh() {', '    function updateAccountSummary() {');
  assert.ok(refresh.includes('if (data && data.current && data.current.uid) sessionDirtyUid = String(data.current.uid).trim();'), '会话脏标记复用账号快照里的当前账号 避免额外 /api/current');
});

test('翻译观察器常驻 body，中文界面回调快速返回避免无谓遍历', () => {
  assert.ok(!injectSource.includes("if (WBS_LANGUAGE === 'en' && typeof MutationObserver !== 'undefined') {"), '中文启动也要创建观察器，运行期切英文后新节点才能自动翻译');
  assert.match(injectSource, /if \(typeof MutationObserver !== 'undefined'\) \{\s*i18nObserver = new MutationObserver\(function \(records\) \{/, '观察器按浏览器能力创建');
  assert.ok(injectSource.includes('if (WBS_LANGUAGE !== \'en\') return;'), '回调内仍保留中文快速返回');
  const i18nObsStart = injectSource.indexOf('i18nObserver = new MutationObserver(function (records) {');
  assert.ok(injectSource.slice(i18nObsStart, i18nObsStart + 400).includes("if (WBS_LANGUAGE !== 'en') return;"));
  assert.ok(injectSource.includes('registerDisposer(function () { if (i18nObserver) i18nObserver.disconnect(); i18nObserver = null; });'), '观察器 disposer 始终注册');
});

test('独立应用引导脚本解析后立即尝试展开并保留 DOMContentLoaded 与 150ms 重试兜底', () => {
  const html = app.renderStandaloneApp({
    script: 'window.__panelMarker = 1;', appName: 'WorkBabby', version: '5.2.0.21', profileName: 'WorkBuddy',
  });
  const start = html.indexOf('  var attempts = 0;');
  const end = html.indexOf('</script>', start);
  assert.ok(start >= 0 && end > start, '引导脚本必须可定位');
  const boot = html.slice(start, end);
  assert.ok(boot.includes('attempts >= 20'), '保留最多 20 次尝试上限');
  assert.ok(/setTimeout\(tick, attempts <= 3 \? 30 : 150\);/.test(boot), '晚就绪时短间隔兜底 之后按 150ms 重试');
  assert.ok(boot.includes('  tick();\n  if (document.readyState'), '解析后立即调用 tick 展开面板');
  assert.ok(boot.includes("document.readyState === 'loading'") && boot.includes("addEventListener('DOMContentLoaded'"), '保留 DOMContentLoaded 兜底');
  assert.ok(!boot.includes('else setTimeout(tick, 30);'), '不再固定等 30ms 才首次展开');
  assert.equal((html.match(/<\/script>/g) || []).length, 5, '页面仍只保留五个脚本闭合标签');
  assert.ok(boot.includes('var attempts = 0;'), '引导脚本保持原有变量形态');
});
