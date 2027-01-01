'use strict';

// UI 性能迭代守卫：液罐空闲降频、指针热路径 rAF 合并、常驻合成层收口、会话列表与独立应用降载。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const injectSource = read('inject.js');
const app = require('../standalone-app.js');

function sliceBetween(from, to) {
  const start = injectSource.indexOf(from);
  const end = injectSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, '切片失败: ' + from);
  return injectSource.slice(start, end);
}

test('液罐 rAF 空闲降到约 25fps，交互/运行恢复全速且隐藏与关闭动效仍停循环', () => {
  const src = sliceBetween('function usageTankEnergetic() {', 'function usageTankOnBlur() {');
  assert.ok(src.includes('USAGE_TANK_IDLE_FRAME_MS'), '空闲帧间隔常量应参与节流');
  assert.ok(src.includes('if (!bar || st.tankBlurred || document.hidden || !usageStatMotionEnabled()) {'), '失焦/隐藏/关闭动效停循环语义保留');
  const drawTs = [];
  const pending = [];
  const state = { tankBlurred: false, heroLevel: 0.4, levelShown: 0.4 };
  const sandbox = {
    Math, Number, WBS_USAGE_GENERATION: 1, USAGE_TANK_IDLE_SPEED: 0.55, USAGE_TANK_IDLE_FRAME_MS: 40,
    window: { __wbsUsageGeneration: 1 }, document: { hidden: false }, conversationUsage: state,
    usageBoilRunning: () => !!(state.state && state.state.live), usageDragLevel: () => (sandbox.drag == null ? null : sandbox.drag),
    usageTankBar: () => ({ clientWidth: 80, clientHeight: 120, closest: () => ({ classList: { contains: () => false } }) }),
    usageStatMotionEnabled: () => sandbox.motion !== false,
    usageTankDraw: () => { drawTs.push(state.tankDrawAt); },
    requestAnimationFrame: (fn) => { pending.push(fn); return pending.length; },
    motion: true, drag: null,
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.__frame = usageTankFrame;', sandbox);
  const step = (ts) => { const fn = pending.pop() || sandbox.__frame; pending.length = 0; fn(ts); };
  for (const ts of [0, 16, 32, 48, 64, 80, 96, 112]) step(ts);
  assert.ok(drawTs.length >= 2 && drawTs.length <= 4, '空闲时不再逐帧绘制: ' + drawTs.length);
  for (let i = 1; i < drawTs.length; i++) assert.ok(drawTs[i] - drawTs[i - 1] >= 40, '空闲绘制间隔至少约 40ms');
  const idleDraws = drawTs.length;
  state.state = { live: true };
  for (const ts of [128, 144, 160]) step(ts);
  assert.equal(drawTs.length, idleDraws + 3, '运行中交互恢复逐帧绘制');
  sandbox.document.hidden = true;
  step(176);
  assert.equal(state.tankRaf, 0, '隐藏时停掉循环');
  assert.equal(drawTs.length, idleDraws + 3, '隐藏后不再绘制');
  sandbox.document.hidden = false;
  sandbox.motion = false;
  sandbox.__frame(192);
  assert.equal(state.tankRaf, 0, '关闭动效/低负载时停循环');
  assert.equal(drawTs.length, idleDraws + 3);
});

function popoverHarness(from, to, name) {
  const src = sliceBetween(from, to);
  const handlers = { doc: {}, handle: {} };
  const grid = { hidden: false };
  const saves = [];
  const rafs = new Map();
  let rafSeq = 0;
  const popover = { hidden: false, style: {}, classList: { add() {}, remove() {} }, getBoundingClientRect: () => ({ left: 100, top: 100, width: 240, height: 300 }) };
  const handle = {
    addEventListener(type, fn) { handlers.handle[type] = fn; },
    removeEventListener(type) { delete handlers.handle[type]; },
    setPointerCapture() {}, releasePointerCapture() {},
  };
  const box = {
    Math, Date, isFinite, parseFloat, conversationUsage: { interacting: false }, popover, handle,
    localStorage: { setItem() {} },
    document: { addEventListener(type, fn) { handlers.doc[type] = fn; }, removeEventListener(type) { delete handlers.doc[type]; } },
    window: { innerWidth: 1440, innerHeight: 900, getComputedStyle: () => ({ left: '100px', top: '100px', width: '240px', height: '300px' }) },
    requestAnimationFrame(fn) { const id = ++rafSeq; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    listen(target, type, fn) { (target === handle ? handlers.handle : handlers.doc)[type] = fn; },
    hideUsageContextGrid() { grid.hidden = true; }, pinUsageDetail() {}, scheduleHideUsageDetail() {}, positionUsageSliderConfig() {},
    clampUsagePopover(left, top) { return { left, top }; }, usageSyncWidthClasses() {},
    saveUsagePopoverPos(left, top) { saves.push([left, top]); }, positionUsagePopover() {}, clearUsagePopoverPos() {},
    USAGE_POPOVER_MIN_WIDTH: 140, USAGE_POPOVER_MAX_WIDTH: 420, USAGE_POPOVER_WIDTH_KEY: 'wbs-usage-width',
  };
  vm.createContext(box);
  vm.runInContext(src + '\nthis.start = ' + name + ';', box);
  box.start(popover, handle);
  const flush = () => { const list = Array.from(rafs.values()); rafs.clear(); for (const fn of list) fn(0); };
  return { handlers, grid, popover, saves, rafs, flush };
}

test('小窗拖动与调宽 pointermove 同帧合并，松手落最终位置与持久化', () => {
  const drag = popoverHarness('function wireUsagePopoverDrag(', 'function wireUsagePopoverResize(', 'wireUsagePopoverDrag');
  drag.handlers.handle.pointerdown({ button: 0, clientX: 200, clientY: 110, pointerId: 1, cancelable: true, preventDefault() {}, target: {} });
  drag.handlers.doc.pointermove({ clientX: 260, clientY: 110, cancelable: true, preventDefault() {} });
  assert.equal(drag.grid.hidden, true, '拖动开始同步收起占用网格');
  assert.equal(drag.rafs.size, 1, '连续移动只排一帧');
  assert.equal(drag.popover.style.left, '100px', 'rAF 前不写 left');
  drag.handlers.doc.pointermove({ clientX: 280, clientY: 120, cancelable: true, preventDefault() {} });
  assert.equal(drag.rafs.size, 1, '同一帧重复移动不追加 rAF');
  drag.flush();
  assert.deepEqual([drag.popover.style.left, drag.popover.style.top], ['180px', '110px'], '同帧末位置一次写入');
  drag.handlers.doc.pointermove({ clientX: 300, clientY: 110, cancelable: true, preventDefault() {} });
  drag.handlers.doc.pointerup({});
  assert.deepEqual([drag.popover.style.left, drag.popover.style.top], ['200px', '100px'], 'pointerup 冲刷最后一帧');
  assert.deepEqual(drag.saves[drag.saves.length - 1], [200, 100], '持久化读取到最终位置');

  const resize = popoverHarness('function wireUsagePopoverResize(', '// 布局顺序：模块顺序与瓦片顺序各自落盘', 'wireUsagePopoverResize');
  resize.handlers.handle.pointerdown({ button: 0, clientX: 100, clientY: 200, pointerId: 1, cancelable: true, preventDefault() {}, target: {} });
  resize.handlers.doc.pointermove({ clientX: 60, clientY: 200, cancelable: true, preventDefault() {} });
  assert.equal(resize.grid.hidden, true, '调宽同步收起占用网格');
  assert.equal(resize.popover.style.width, undefined, 'rAF 前不写 width');
  resize.flush();
  assert.equal(resize.popover.style.width, '280px', '同帧末宽度一次写入');
  resize.handlers.doc.pointermove({ clientX: 40, clientY: 200, cancelable: true, preventDefault() {} });
  resize.handlers.doc.pointerup({});
  assert.equal(resize.popover.style.width, '300px', '松手冲刷最终宽度');
});

test('额度行指针判定按帧合并，离开小窗仍同步隐藏并取消待执行帧', () => {
  assert.match(injectSource, /conversationUsage\.quotaPointer = \{ x: event\.clientX, y: event\.clientY \};[\s\S]{0,320}if \(!conversationUsage\.quotaTipRow\) return;[\s\S]{0,260}conversationUsage\.quotaSyncRaf = requestAnimationFrame/);
  assert.match(injectSource, /if \(typeof requestAnimationFrame !== 'function'\) \{ syncUsageQuotaTip\(\); return; \}/);
  assert.match(injectSource, /listen\(popover, 'mouseleave', function \(\) \{\s*\n\s*conversationUsage\.quotaPointer = null;\s*\n\s*hideUsageQuotaTip\(\);\s*\n\s*\}\);/);
  const src = sliceBetween('function hideUsageQuotaTip() {', '// 指针是否还在额度行上');
  let cancelled = 0;
  const sandbox = { conversationUsage: { quotaTipRow: {}, quotaTip: { hidden: false }, quotaSyncRaf: 7 }, cancelAnimationFrame(id) { cancelled = id; } };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.hide = hideUsageQuotaTip;', sandbox);
  sandbox.hide();
  assert.equal(cancelled, 7, '隐藏时取消待执行判定帧');
  assert.equal(sandbox.conversationUsage.quotaSyncRaf, 0);
  assert.equal(sandbox.conversationUsage.quotaTipRow, null);
  assert.equal(sandbox.conversationUsage.quotaTip.hidden, true);
});

test('常量合成层与低负载选择器收口，transition:all 已替换为具体属性', () => {
  const rollBase = injectSource.match(/\.wbs-roll-value\{[^']+\}/);
  assert.ok(rollBase && rollBase[0].includes('will-change:transform'), '既有滚动类基线规则仍保留');
  assert.ok(injectSource.includes('.wbs-roll-value:not(.is-roll-rise):not(.is-roll-fall):not(.is-roll-settled){will-change:auto}'), '非滚动期撤销 will-change');
  const connWorld = injectSource.match(/\.wbs-conn-world\{[^']+\}/);
  assert.ok(connWorld && !connWorld[0].includes('will-change'), '连线世界层不再常驻 will-change');
  assert.ok(injectSource.includes('.wbs-conn-canvas.is-gesturing .wbs-conn-world{will-change:transform}'), '仅手势期间提升连线层');
  const liteTrans = injectSource.match(/html\[data-wbs-lite="1"\] :is\(\.wbs-root,#wbs-ide-statusbar-root[^']+\{transition-duration:0s!important;animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important\}/);
  assert.ok(liteTrans, '低负载过渡规则存在');
  assert.ok(!/\.wbs-root \*/.test(liteTrans[0]), ':is 内不再混入泛后代通配');
  assert.ok(/html\[data-wbs-lite="1"\] :is\([^)]+\) \*\{transition-duration:0s!important/.test(liteTrans[0]), '后代通配收窄为容器作用域通配');
  assert.equal((injectSource.match(/transition:all\b/g) || []).length, 0, '不再保留 transition:all');
});

test('独立应用背景只在 key 变化时写 style，恢复可见立即补一拍主题轮询', () => {
  const html = app.renderStandaloneApp({ script: '1;', appName: 'WorkBabby', version: '1', buildId: 'b', profileName: 'WorkBuddy' });
  assert.ok(html.includes('setInterval(pollTheme, 600)'));
  assert.ok(html.includes("document.addEventListener('visibilitychange', function () {\n    if (document.visibilityState !== 'hidden') pollTheme();\n  });"));
  const start = html.indexOf('function applyWddBackground(t) {');
  const end = html.indexOf('function applyWddTheme(payload) {', start);
  assert.ok(start > 0 && end > start);
  const src = html.slice(start, end);
  const makeEl = (id) => ({ id, style: {}, classList: { toggle() {} }, setAttribute() {} });
  const layers = { 'wdd-bg-layer': makeEl('wdd-bg-layer'), 'wdd-mask-layer': makeEl('wdd-mask-layer') };
  let writes = 0;
  const sandbox = {
    Math, Number, String, lastBackgroundKey: '',
    document: {
      body: { insertBefore() {}, firstChild: null },
      documentElement: { style: { setProperty() { writes += 1; } } },
      getElementById: (id) => layers[id] || null,
      createElement: () => makeEl(''),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.apply = applyWddBackground;', sandbox);
  sandbox.apply({ background: 'url("a.png")', mask: 0.3, blur: 0 });
  const first = writes;
  assert.ok(first > 0, '首次应写入背景样式与变量');
  sandbox.apply({ background: 'url("a.png")', mask: 0.3, blur: 0 });
  assert.equal(writes, first, 'key 未变不再重复 setProperty');
  sandbox.apply({ background: 'url("a.png")', mask: 0.5, blur: 0 });
  assert.ok(writes > first, 'key 变化后重新写入');
});

test('会话列表非批量重绘不再白跑工作区复选框查询', () => {
  assert.ok(injectSource.includes("var wsBoxes = sessionsState.batchMode && listEl.querySelectorAll ? listEl.querySelectorAll('.wbs-ws-check') : [];"));
  assert.ok(injectSource.includes('function bindSessEvents(listEl) {\n      reanchorSessPop(listEl);'), '重绘后浮层锚点修正保留');
});
