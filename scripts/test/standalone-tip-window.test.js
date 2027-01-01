'use strict';

// 独立浮窗：成长计划与账号备注挂在面板外侧的原生小窗里，由浮窗页面自己加载面板脚本按浮窗模式渲染。
// 锁定浮窗页面壳 原生桥接 浮窗模式自渲染分支与守护进程带票据路由。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { renderStandaloneTip } = require('../standalone-app.js');
const ROOT = path.resolve(__dirname, '..');
const injectSource = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8');
const daemonSource = fs.readFileSync(path.join(ROOT, 'daemon.js'), 'utf8');
function loadTipBridge() {
  const start = injectSource.indexOf('    // ===== 外挂浮窗：成长计划 账号备注改由原生壳的独立小窗贴在面板外侧显示 不遮挡面板 =====');
  const end = injectSource.indexOf('    function creditPopoverHtml(segment) {');
  assert.ok(start > 0 && end > start, '外挂浮窗桥接代码块应存在于 inject.js');
  const block = injectSource.slice(start, end);
  const calls = [];
  const win = {
    wddTipShow(value) { calls.push({ name: 'show', value }); return Promise.resolve({ ok: true }); },
    wddTipHide() { calls.push({ name: 'hide' }); return Promise.resolve({ ok: true }); },
  };
  const disposers = [];
  const factory = new Function(
    'window', 'registerDisposer',
    'var externalTipEventHandler = null;\nvar externalTipEventHandlers = Object.create(null);\n' + block +
    '\nreturn { bridge: externalTipBridge, show: externalTipShow, hide: externalTipHide, anchor: externalTipAnchorRect, setHandler: function (fn) { externalTipEventHandler = fn; }, handlers: externalTipEventHandlers };'
  );
  const api = factory(win, function (fn) { disposers.push(fn); });
  api.win = win;
  api.calls = calls;
  api.disposers = disposers;
  return api;
}
test('浮窗页面壳内嵌面板脚本 带模式参数 透明背景与主题轮询', () => {
  const html = renderStandaloneTip({
    appName: 'WorkBabby', profileName: 'WorkBuddy',
    theme: { id: 'dark', resolved: 'dark', dark: true, colors: {} },
    script: 'window.__panelMarker = 1;', kind: 'growth', uid: 'user-1',
  });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('data-wdd-tip-page="1"') && html.includes('data-wdd-profile="WorkBuddy"'));
  assert.ok(html.includes('id="wdd-tip-root"'));
  // 浮窗页面自己跑面板脚本 不再由面板页推送 HTML 与整份样式。
  assert.ok(html.includes('window.__panelMarker = 1;'));
  assert.ok(html.includes('window.__WDD_TIP_MODE__ = {"kind":"growth","uid":"user-1","lang":"zh"}'));
  assert.ok(!html.includes('__wddTipRender'), '不再依赖面板推送渲染');
  // 透明背景与浮层铺满窗口 去掉窗口内定位约束 由原生小窗负责摆放。
  assert.ok(html.includes('background:transparent !important'));
  assert.ok(html.includes('#wdd-tip-root>.wbs-status-popover,#wdd-tip-root>.wbs-account-note-popover{position:static !important'));
  // 主题与面板同源轮询 深浅色与自定义主题立即生效。
  assert.ok(html.includes("'/panel/theme'"));
  assert.ok(html.includes('"id":"dark"'));
  // 原生绑定晚于首次导航注册时短暂重载拿绑定。
  assert.ok(html.includes('typeof window.wddTipEvent') && html.includes('typeof window.wddTipSize') && html.includes('location.reload'));
});
test('浮窗页面转义属性与脚本闭合标签 防止破坏页面', () => {
  const html = renderStandaloneTip({
    appName: '<b>W</b>', profileName: 'x" onload="alert(1)',
    script: 'var s = "</script><script>window.__pwned = 1</script>";', kind: 'note', uid: 'u"</script>',
  });
  assert.ok(!html.includes('onload="alert(1)'));
  assert.ok(html.includes('&lt;b&gt;W&lt;/b&gt;'));
  assert.ok(html.includes('<\\/script>'));
  assert.ok(!html.includes('</script><script>window.__pwned'));
  assert.ok(html.includes('__WDD_TIP_MODE__ = {"kind":"note","uid":"u\\"</script>","lang":"zh"}') || html.includes('__WDD_TIP_MODE__ = {"kind":"note"'));
});
test('守护进程注册带票据校验的 /panel/tip 路由 传入面板脚本与模式参数', () => {
  const guard = daemonSource.indexOf('isAllowedApiHost(req.headers.host)');
  const route = daemonSource.indexOf("req.url === '/panel/tip'");
  assert.ok(guard > 0 && route > guard, '浮窗路由必须在入口 Host 校验之后');
  const routeBlock = daemonSource.slice(route, route + 2400);
  assert.ok(routeBlock.includes('renderStandaloneTip({'));
  assert.ok(routeBlock.includes('script: buildInjectScript()'), '浮窗页面复用同一份面板脚本');
  assert.ok(routeBlock.includes("searchParams.get('kind')") && routeBlock.includes("searchParams.get('uid')"));
  assert.ok(routeBlock.includes('panelTicketMatches(tipTicket)'));
});
test('外挂桥接：原生提供绑定才启用 没有原生壳时保留窗口内浮层', () => {
  const api = loadTipBridge();
  assert.ok(api.bridge(), '原生绑定齐全时启用外挂浮窗');
  const hideBinding = api.win.wddTipHide;
  api.win.wddTipHide = undefined;
  assert.equal(api.bridge(), null);
  api.win.wddTipHide = hideBinding;
  assert.ok(api.bridge());
});
test('外挂桥接：只发送显示目标与锚点 不再推送内容与样式', () => {
  const api = loadTipBridge();
  // 面板初始化先清一次残留外挂浮窗 避免旧页面留下的固定小窗悬空。
  assert.deepEqual(api.calls.map((c) => c.name), ['hide'], '初始化清掉残留浮窗');
  api.calls.length = 0;
  api.show({ kind: 'growth', uid: 'u1', anchorLeft: 10, anchorTop: 20, width: 620, height: 620, pinned: true });
  api.show({ kind: 'note', uid: 'u2', anchorLeft: 5, anchorTop: 30, width: 280, height: 220 });
  api.hide();
  assert.deepEqual(api.calls.map((c) => c.name), ['show', 'show', 'hide']);
  const first = JSON.parse(api.calls[0].value);
  assert.equal(first.kind, 'growth');
  assert.equal(first.uid, 'u1');
  assert.equal(first.width, 620);
  assert.equal(first.pinned, true);
  assert.equal(first.html, undefined, '不再跨窗口传内容');
  assert.equal(api.calls.some((c) => c.name === 'css'), false, '不再跨窗口传整份样式');
  const rect = { left: 12.4, top: 30.6, width: 22, height: 18.2 };
  assert.deepEqual(api.anchor({ getBoundingClientRect: () => rect }), { anchorLeft: 12, anchorTop: 30, anchorWidth: 23, anchorHeight: 19 }, '锚点矩形向外取整完整包住触发元素');
  assert.deepEqual(api.anchor(null), { anchorLeft: 0, anchorTop: 0, anchorWidth: 0, anchorHeight: 0 });
  assert.ok(first.showId > 0 && JSON.parse(api.calls[1].value).showId > first.showId, '每次显示带递增编号用于过滤过期自动收起');
});

test('外挂桥接：浮窗事件解析负载并转交当前浮层处理函数 销毁时清理', () => {
  const api = loadTipBridge();
  const received = [];
  api.setHandler(function (event, payload) { received.push([event, payload]); });
  api.win.__wddTipEvent('autohide', '');
  api.win.__wddTipEvent('saved', JSON.stringify({ uid: 'u1', note: '备注' }));
  api.win.__wddTipEvent('closed', '{bad json');
  assert.deepEqual(received[0], ['autohide', {}]);
  assert.deepEqual(received[1], ['saved', { uid: 'u1', note: '备注' }]);
  assert.deepEqual(received[2], ['closed', {}]);
  api.show({ kind: 'growth', uid: 'u1', slot: 'growth', pinned: false });
  const activeId = JSON.parse(api.calls[api.calls.length - 1].value).showId;
  api.win.__wddTipEvent('autohide', JSON.stringify({ showId: activeId - 1 }), 'growth');
  assert.equal(received.length, 3, '过期编号的自动收起被忽略');
  api.win.__wddTipEvent('autohide', JSON.stringify({ showId: activeId }), 'growth');
  assert.equal(received.length, 4, '当前显示编号的自动收起正常转交');
  assert.equal(received[3][1].showId, activeId);
  assert.equal(api.disposers.length, 1);
  api.disposers[0]();
  assert.equal(api.win.__wddTipEvent, undefined);
});

test('面板侧外挂分支：只通知显示 关闭与保存结果由浮窗事件回传', () => {
  const growthStart = injectSource.indexOf('function setupDailyProgressPopover()');
  const growthEnd = injectSource.indexOf('function setupModelRateLimitPopover()');
  const growth = injectSource.slice(growthStart, growthEnd);
  assert.ok(growth.includes('var external = !!externalTipBridge();'));
  assert.ok(growth.includes("payload.kind = 'growth'"));
  assert.ok(growth.includes('externalTipShow(payload)'));
  assert.ok(growth.includes("externalTipHide('growth')"));
  assert.ok(growth.includes('hideStatusPopover(previous);'), '没有原生壳时仍走窗口内浮层');
  assert.ok(growth.includes("event === 'closed' || event === 'autohide'"));
  assert.ok(growth.includes('externalTipEventHandler = growthTipEvent'));

  const noteStart = injectSource.indexOf('function setupAccountNotePopover()');
  const noteEnd = injectSource.indexOf('function setupDailyProgressPopover()');
  const note = injectSource.slice(noteStart, noteEnd);
  assert.ok(note.includes('var external = !!externalTipBridge();'));
  assert.ok(note.includes("payload.kind = 'note'"));
  assert.ok(note.includes('externalTipShow(payload)'));
  assert.ok(note.includes("externalTipHide('note')"));
  assert.ok(note.includes("event === 'saved'"), '备注保存后标题同步');
  assert.ok(note.includes('applySavedNote('));
  assert.ok(note.includes('function noteEditorHtml(value)'), '窗口内与浮窗共用同一套编辑器结构');
});

test('浮窗模式自渲染：复用成长渲染与领取逻辑 备注本地保存', () => {
  assert.ok(injectSource.includes('window.__WDD_TIP_MODE__'), '浮窗页面通过全局模式标记进入浮窗模式');
  assert.ok(injectSource.includes('if (isTipModeBuild) return buildTipPopoverMode(window.__WDD_TIP_MODE__, lifecycle);'));
  const start = injectSource.indexOf('function buildTipPopoverMode(tipMode, lifecycle) {');
  const end = injectSource.indexOf('    return { destroy: lifecycle.destroy, alive: lifecycle.alive };', start);
  assert.ok(start > 0 && end > start, '浮窗模式函数应位于 build 内');
  const mode = injectSource.slice(start, end);
  // 跳过常规面板初始化后补齐成长渲染和领取用到的状态。
  assert.ok(mode.includes('alive = true;'));
  assert.ok(mode.includes('GROWTH_TIER_NAMES =') && mode.includes('GROWTH_TIER_DEFAULTS =') && mode.includes('GROWTH_TIER_CLAIMABLE ='));
  assert.ok(mode.includes('dailyProgressRefreshPromises = {}') && mode.includes('streakClaimPromises = {}') && mode.includes('buddyClaimPromises = {}'));
  // 自己请求账号数据并渲染，不依赖面板推送。
  assert.ok(mode.includes("api('/api/accounts')"));
  assert.ok(mode.includes('dailyProgressPopoverHtml(currentAccount)'));
  assert.ok(mode.includes('refreshDailyProgressAccount(uid, true)'));
  assert.ok(mode.includes('claimStreakTierReward(uid,') && mode.includes('claimFirstBuddyForAccount(uid)'));
  assert.ok(mode.includes('openOfficialGrowthCenter()'));
  assert.ok(mode.includes('confirmCurrentGrowthAccount(uid)'));
  // 备注编辑在浮窗内完成保存与状态提示，保存结果通知面板同步标题。
  assert.ok(mode.includes("api('/api/accounts/note'"));
  assert.ok(mode.includes("sendEvent('saved', { uid: uid, note: value })"));
  assert.ok(mode.includes("sendEvent('hide', '')"));
  assert.ok(mode.includes("sendEvent('hold'"));
  // 尺寸上报驱动原生窗口贴合内容高度；内容渲染完成才通知原生显示窗口 避免空白先出现。
  assert.ok(mode.includes('window.wddTipSize(height, 0)'));
  assert.ok(mode.includes('new ResizeObserver'));
  assert.ok(mode.includes("sendEvent('ready', { kind: currentKind, uid: currentUid })"), '就绪事件上报当前渲染模式 页面重载后能重新对齐');
  assert.ok(mode.includes('window.__wddTipRefresh = function ()'), '同一浮层重复显示时刷新数据不重载');
  // 倒计时本地刷新。
  assert.ok(mode.includes('dailyTravelCountdownText('));
  // 模型限流徽标走外挂浮窗 汇总按钮留在面板内向下展开。
  assert.ok(mode.includes('function mountRateLimit(uid)') && mode.includes('modelRateLimitPopoverHtml(account)') && !mode.includes('modelRateLimitSummaryPopoverHtml(state.accounts || [])'), '浮窗页只支持模型限流徽标');
  assert.ok(mode.includes("else if (kind === 'rate-limit') currentMount = mountRateLimit(uid)"), '浮窗模式分派模型限流徽标挂载');
  assert.ok(mode.includes('MODEL_LIMIT_RING_CIRCUMFERENCE = 2 * Math.PI * MODEL_LIMIT_RING_RADIUS'), '浮窗模式补齐模型限流圆环常量 否则渲染抛错窗永远不出');
  // 不再出现旧的跨窗口内容/样式推送逻辑。
  assert.equal(injectSource.includes('wddTipSetCss'), false);
  assert.equal(injectSource.includes('wddTipNoteState'), false);
  assert.equal(injectSource.includes('wddTipPointerInside'), false);
});


test('浮层互斥：未固定浮层只保留一个，已固定保留，同组不互关', () => {
  const vm = require('vm');
  const start = injectSource.indexOf('    var floatingOverlayRegistry = [];');
  const end = injectSource.indexOf('    var closeDailyProgressPopover = null;', start);
  assert.ok(start > 0 && end > start, '浮层协调代码应存在');
  const code = injectSource.slice(start, end) + '\nthis.registerFloatingOverlay = registerFloatingOverlay; this.unregisterFloatingOverlay = unregisterFloatingOverlay; this.closeTransientFloatingOverlays = closeTransientFloatingOverlays;';
  const box = {};
  vm.createContext(box);
  vm.runInContext(code, box);
  const log = [];
  const make = (name, pinned, group) => {
    const entry = { name, group, open: true, isOpen: () => entry.open, isPinned: () => pinned, close: () => { entry.open = false; log.push(name); } };
    box.registerFloatingOverlay(entry);
    return entry;
  };
  const a = make('a', false, '');
  const pinned = make('b', true, '');
  const c = make('c', false, '');
  const g1 = make('g1', false, 'credit');
  const g2 = make('g2', false, 'credit');

  box.closeTransientFloatingOverlays(a);
  assert.deepEqual(log.slice().sort(), ['c', 'g1', 'g2'], '打开 a 时关闭其它未固定浮层，固定浮层 b 保留');
  assert.equal(a.open, true, '当前打开的浮层不被自己关掉');
  assert.equal(pinned.open, true);

  log.length = 0;
  a.open = true; c.open = true; g1.open = true; g2.open = true;
  box.closeTransientFloatingOverlays(g2);
  assert.deepEqual(log.slice().sort(), ['a', 'c'], '同组 g1 与 g2 互不关闭，其它未固定浮层全部关闭');
  assert.equal(g1.open, true);
  assert.equal(g2.open, true);
  assert.equal(pinned.open, true, '已固定浮层始终保留');

  log.length = 0;
  a.open = true; c.open = true; g1.open = true; g2.open = true;
  box.closeTransientFloatingOverlays(null);
  assert.deepEqual(log.slice().sort(), ['a', 'c', 'g1', 'g2'], '点空白收起所有未固定浮层');
  assert.equal(pinned.open, true);

  box.unregisterFloatingOverlay(pinned);
  assert.equal(box.floatingOverlayRegistry.indexOf(pinned), -1, '注销后不再参与协调');
});

test('固定浮窗不提供拖动：页面与原生壳都去掉拖拽逻辑', () => {
  for (const needle of ['makePopoverDraggable', 'popoverApplyManualPos', '__wbsManualPos', 'bindTipDrag', 'wddTipDrag', 'standaloneTipDragBindingFor', 'TipDragBound']) {
    assert.equal(injectSource.includes(needle), false, '面板脚本不再包含拖动逻辑：' + needle);
  }
  assert.equal(injectSource.includes('cursor:grab}'), false, '固定浮窗不再显示可拖动光标');
  assert.equal(injectSource.includes('is-pinned.is-dragging'), false, '去掉固定浮窗拖动中样式');
  const go = fs.readFileSync(path.join(ROOT, 'windows-native', 'window.go'), 'utf8');
  assert.equal(go.includes('standaloneTipDragBindingFor'), false, '原生壳不再提供浮窗拖动绑定');
  assert.equal(go.includes('wddTipDrag'), false, '浮窗 WebView 不再绑定 wddTipDrag');
  assert.equal(go.includes('ManualLeft'), false, '原生壳不再记录浮窗手动位置');
  // 原生壳里仍保留其它拖动循环（机器人小窗与面板标题栏）不受影响。
  assert.ok(go.includes('standaloneRobotPointerDown') && go.includes('startNativeWindowLoop(standaloneRobotHwnd, htCaption)'), '机器人小窗拖动保留');
});

test('固定态外挂浮窗持续显示：固定后不再被预览降级 重载后按当前目标重新对齐', () => {
  const go = fs.readFileSync(path.join(ROOT, 'windows-native', 'window.go'), 'utf8');
  // 已固定的可见浮窗收到预览请求时忽略，保持固定状态与内容直到面板明确收起。
  assert.ok(go.includes('if st.Visible && st.Pinned && !meta.Pinned {'), '原生壳拒绝预览降级固定窗');
  assert.ok(go.includes('st.Pinned = false\n\tst.HoverOut = time.Time{}'), '槽位隐藏时同步清空固定状态');
  // 页面就绪上报自己的模式：页面重载回到初始地址模式后重新下发当前固定/预览目标。
  assert.ok(go.includes('var readyMode struct {') && go.includes('readyMode.Kind != st.Kind || readyMode.UID != st.UID'), '就绪事件校验页面当前模式');
  assert.ok(go.includes('__wddTipSetMode("+strconv.Quote(st.Kind)+","+strconv.Quote(st.UID)+")'), '模式不一致时重新下发目标模式');
  assert.equal(go.includes('PageKind'), false, '去掉会与页面重载失步的页内模式记账');
  // 预览窗摆放避开已固定窗，固定窗继续完整可见。
  assert.ok(go.includes('pinnedRects := append([]windowRect(nil), placed...)') && go.includes('悬停预览不遮挡已固定浮窗'), '预览窗避让固定窗');
  assert.ok(go.includes('if standaloneTipAnyVisible() {\n\t\t\t\tstandaloneTipApplyGeometry()\n\t\t\t}'), '宿主前台状态切换时同步浮窗层级');
  // 面板侧：固定备注切换目标时保持固定，失焦不收起固定窗。
  const noteStart = injectSource.indexOf('function setupAccountNotePopover()');
  const noteEnd = injectSource.indexOf('function setupDailyProgressPopover()', noteStart);
  const note = injectSource.slice(noteStart, noteEnd);
  assert.ok(note.includes('if (pinned && !edit) return;') && note.includes('var keepPinned = pinned || !!edit;') && note.includes('pinned = keepPinned;'), '固定备注悬停不换目标 切到其它账号继续保持固定');
  assert.ok(note.includes('if (keepPinned && pinned && external) return;'), '列表重建不收起固定的外挂备注');
  assert.ok(injectSource.includes("if (typeof closeAccountNotePopover === 'function') closeAccountNotePopover(true);"), '后台重建账号列表保留固定备注');
  const tipModeStart = injectSource.indexOf('function buildTipPopoverMode(tipMode, lifecycle) {');
  const tipModeEnd = injectSource.indexOf('    return { destroy: lifecycle.destroy, alive: lifecycle.alive };', tipModeStart);
  const tipMode = injectSource.slice(tipModeStart, tipModeEnd);
  assert.ok(tipMode.includes("if (noteWrap.classList && noteWrap.classList.contains('is-pinned')) return;"), '固定备注窗失焦不自动收起');
  // 面板侧固定后悬停其它同类触发项不替换不取消固定，收起时才通知原生壳。
  const flowStart = injectSource.indexOf('function setupFlowPopover()');
  const flowEnd = injectSource.indexOf('function setupModelRateLimitPopover()', flowStart);
  const flow = injectSource.slice(flowStart, flowEnd);
  assert.ok(flow.includes('if (!shouldPin && pinned) return;'), '固定后悬停不替换明细浮窗');
  assert.ok(flow.includes('if (previous) externalTipHide(config.slot);'), '没有打开过的浮窗不误发收起');
  const growthStart = injectSource.indexOf('function setupDailyProgressPopover()');
  const growthEnd = injectSource.indexOf('function setupFlowPopover()', growthStart);
  const growth = injectSource.slice(growthStart, growthEnd);
  assert.ok(growth.includes('if (!shouldPin && pinned) return;'), '固定后悬停不替换成长计划浮窗');
  assert.ok(growth.includes("if (previous) externalTipHide('growth');"), '没有打开过的浮窗不误发收起');
  // 面板重新加载时清掉上一次页面残留的外挂浮窗。
  assert.ok(injectSource.includes("if (externalTipBridge()) externalTipHide('');"), '面板初始化清理残留外挂浮窗');
});

test('浮层统一协调接线：所有浮层接入互斥，固定浮层只被外部点击收起，固定窗不提供拖动', () => {
  // 各类浮层打开时都关闭其它未固定浮层并登记自己的固定状态。
  const closeCalls = (injectSource.match(/closeTransientFloatingOverlays\(/g) || []).length;
  assert.ok(closeCalls >= 8, '各浮层 show 均应调用未固定浮层互斥，实际 ' + closeCalls);
  for (const needle of [
    'closeTransientFloatingOverlays(creditOverlayEntry)',
    'closeTransientFloatingOverlays(tokenOverlayEntry)',
    'closeTransientFloatingOverlays(creditSummaryEntry)',
    'closeTransientFloatingOverlays(noteOverlayEntry)',
    'closeTransientFloatingOverlays(growthOverlayEntry)',
    'closeTransientFloatingOverlays(flowOverlayEntry)',
    'closeTransientFloatingOverlays(rateLimitOverlayEntry)',
  ]) {
    assert.ok(injectSource.includes(needle), '缺少浮层互斥调用：' + needle);
  }
  assert.ok(injectSource.includes('unregisterFloatingOverlay(creditSummaryEntry)') && injectSource.includes('unregisterFloatingOverlay(noteOverlayEntry)') && injectSource.includes('unregisterFloatingOverlay(growthOverlayEntry)'), '销毁时注销浮层条目');
  const pinnedCloseStart = injectSource.indexOf('function closePinnedStatusPopovers() {');
  const pinnedClose = injectSource.slice(pinnedCloseStart, injectSource.indexOf('function hideCreditTooltip(force) {', pinnedCloseStart));
  assert.ok(pinnedClose.includes('floatingOverlayRegistry.slice()') && pinnedClose.includes('entry.isPinned && entry.isPinned()'), '全局收起也处理登记表中的固定浮层');

  // 外部点击：点浮层内部或触发项不收起固定浮层；点空白同时收起预览与固定浮层。
  const outsideBlock = "if (target.closest('.wbs-status-popover,.wbs-credit-summary-popover,.wbs-account-note-popover')) return;\n        if (target.closest(WBS_OVERLAY_TRIGGER_SELECTOR)) return;\n        closeTransientFloatingOverlays(null);\n        closePinnedStatusPopovers();";
  assert.ok(injectSource.includes(outsideBlock), '外部点击：浮层与触发项排除且同时收起预览与固定浮层');
  assert.ok(injectSource.includes("if (target.closest('.wbs-status-popover,.wbs-credit-summary-popover,.wbs-account-note-popover')) return;"));
  assert.ok(injectSource.includes("var WBS_OVERLAY_TRIGGER_SELECTOR = '.wbs-flow-tag,.wbs-daily-rings,.wbs-health-model-limit,.wbs-model-rate-limit,.wbs-credit-segment,.wbs-token-cell,.wbs-account-name,[data-act=\"model-rate-limit-summary\"],[data-act=\"credit-summary\"]';"));
  // 账号备注：固定时点其它触发项或其它浮层不收起，只在外部点击时收起；悬停走廊尊重固定态。
  const noteStart = injectSource.indexOf('function setupAccountNotePopover()');
  const noteEnd = injectSource.indexOf('function setupDailyProgressPopover()', noteStart);
  const note = injectSource.slice(noteStart, noteEnd);
  assert.ok(note.includes("if (pinned && target.closest && target.closest(WBS_OVERLAY_TRIGGER_SELECTOR)) return;"), '固定备注点击其它触发项不收起');
  assert.ok(note.includes("if (target.closest && target.closest('.wbs-status-popover,.wbs-credit-summary-popover,.wbs-account-note-popover')) return;"), '固定备注点其它浮层不收起');
  assert.ok(note.includes('isPinned: function () { return pinned; }'), '备注悬浮走廊尊重固定态');
  // 固定浮层不再有拖动与手动位置逻辑：位置始终按锚点与边缘吸附计算。
  assert.equal(note.includes('makePopoverDraggable'), false, '备注不再绑定拖动');
  assert.equal(injectSource.includes('__wbsManualPos'), false, '不再记录手动位置');
  assert.equal(injectSource.includes('popoverApplyManualPos'), false, '定位不再应用手动位置');
  assert.equal(injectSource.includes('cursor:grab}'), false, '固定浮窗不再显示可抓取光标');
  assert.equal(injectSource.includes('makePopoverDraggable(node)'), false, '状态浮层不再绑定拖动');

  // 外挂浮窗页面：不再向原生壳请求窗口拖动。
  const modeStart = injectSource.indexOf('function buildTipPopoverMode(tipMode, lifecycle) {');
  const modeEnd = injectSource.indexOf('    return { destroy: lifecycle.destroy, alive: lifecycle.alive };', modeStart);
  const tipMode = injectSource.slice(modeStart, modeEnd);
  assert.equal(tipMode.includes('bindTipDrag'), false, '浮窗页面不再绑定拖动');
  assert.equal(tipMode.includes('wddTipDrag'), false, '浮窗页面不再调用原生拖动绑定');
});

test('原生壳：外挂浮窗同时只保留一个预览、固定槽位保留且不受预览影响', () => {
  const go = fs.readFileSync(path.join(ROOT, 'windows-native', 'window.go'), 'utf8');
  assert.ok(go.includes('if other == st || !other.Visible || other.Pinned {'), '显示新浮窗时收起其它未固定槽位');
  assert.ok(go.includes('st.Pinned = meta.Pinned'), '槽位记录固定状态');
  assert.ok(go.includes('if !st.Visible || st.Pinned || st.Hold {'), '鼠标离开安全死区不收起固定窗外');
  assert.ok(go.includes('if st.Visible && st.Pinned && !meta.Pinned {'), '固定窗忽略预览降级请求');
  assert.ok(go.includes('var standaloneTipSlotsOrder = []string{"growth", "note", "flow", "summary", "ratelimit"}'), '只有模型限流徽标占用外挂槽位 汇总仍在面板内');
  assert.ok(go.includes('case "ratelimit":') && go.includes('return "rate-limit"') && !go.includes('ratelimit-summary'), '槽位映射只保留模型限流徽标');
});

test('浮层覆盖顺序：固定浮层保留时打开预览，预览浮层会被新开的预览替换', () => {
  // 控制器里 fixed 守卫与互斥调用顺序：先更新自身 active/pinned 再关闭其它未固定浮层。
  const flowStart = injectSource.indexOf('function setupFlowPopover()');
  const flowEnd = injectSource.indexOf('function setupModelRateLimitPopover()', flowStart);
  const flow = injectSource.slice(flowStart, flowEnd);
  const showIdx = flow.indexOf('pinned = !!shouldPin;');
  assert.ok(showIdx > 0 && flow.indexOf('closeTransientFloatingOverlays(flowOverlayEntry)', showIdx) > showIdx);
  const growthStart = injectSource.indexOf('function setupDailyProgressPopover()');
  const growthEnd = injectSource.indexOf('function setupFlowPopover()', growthStart);
  const growth = injectSource.slice(growthStart, growthEnd);
  assert.ok(growth.indexOf('closeTransientFloatingOverlays(growthOverlayEntry)') > growth.indexOf('pinned = !!shouldPin;'));
});

test('浮窗外挂页主题轮询：接口带 buildId 时也能实时应用新主题（声明 WDD_PANEL_BUILD_ID）', async () => {
  const html = renderStandaloneTip({ appName: 'WorkBabby', profileName: 'WorkBuddy', version: '5.2.0.25', buildId: 'build-z', theme: { id: 'dark', resolved: 'dark', dark: true, colors: {} }, script: '1;', kind: 'growth', uid: 'u1' });
  const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
  const attrs = {};
  const documentElement = { attrs, style: {}, classList: { add() {}, remove() {} }, setAttribute(k, v) { attrs[k] = String(v); } };
  let styleEl = null, poll = null;
  const payloadOf = (id, dark, colors, buildId = 'build-z') => ({ ok: true, buildId, version: '5.2.0.25', id, resolved: id, dark, colors });
  const state = { reloaded: 0, payload: payloadOf('dark', true, {}) };
  const flush = () => new Promise((r) => setImmediate(r));
  const ctx = vm.createContext({
    JSON, String, Object, RegExp, Promise, Number, Array,
    window: { matchMedia: () => ({ matches: false }) },
    location: { reload: () => { state.reloaded++; } },
    document: { documentElement, getElementById: (id) => (id === 'wdd-theme-tokens' ? styleEl : null), createElement: () => (styleEl = { id: '', textContent: '' }), head: { appendChild() {} }, addEventListener() {} },
    fetch: () => Promise.resolve({ json: () => Promise.resolve(state.payload) }),
    setInterval: (fn) => { poll = fn; return 1; },
  });
  vm.runInContext(script, ctx);
  assert.equal(attrs['data-wbs-theme-id'], 'dark', '首屏主题生效');
  assert.ok(poll, '注册主题轮询');
  state.payload = payloadOf('codex-light', false, { '--wb-button-primary-bg': '#ff5500' });
  poll(); await flush(); await flush();
  assert.equal(attrs['data-wbs-theme-id'], 'codex-light', '构建号相同也要应用新主题');
  assert.ok(styleEl.textContent.includes('--wb-button-primary-bg:#ff5500'), '新主题令牌即时写入');
  assert.equal(state.reloaded, 0, '构建号未变不重载');
  state.payload = payloadOf('dark', true, {}, 'build-other');
  poll(); await flush(); await flush();
  assert.equal(state.reloaded, 1, '构建号变化仍按原逻辑重载');
});

test('外挂浮窗宽度不超过最大槽位 面板用最大宽度保证外侧完整显示', () => {
  const go = fs.readFileSync(path.join(ROOT, 'windows-native', 'window.go'), 'utf8');
  assert.ok(go.includes('standaloneTipMaxSlotWidth = 460'), '面板最大宽度按最宽浮窗外挂槽位计算');
  for (const m of injectSource.matchAll(/payload\.width = (\d+);/g)) assert.ok(Number(m[1]) <= 460, `浮窗宽度 ${m[1]} 超过最大槽位宽度`);
  assert.ok(!go.includes('standaloneTipInlineMode') && go.includes('info.MaxTrackSize.X = maxW'), '内嵌逻辑已移除 改由最大宽度保证外侧浮窗完整');
});
