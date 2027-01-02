'use strict';

// 面板列表与渲染热路径迭代守卫：整表快照去重、滚动条/窄档布局缓存、模型菜单与额度浮层节点复用、页签节点缓存。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const injectSource = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function sliceBetween(from, to) {
  const start = injectSource.indexOf(from);
  const end = injectSource.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, '切片失败: ' + from);
  return injectSource.slice(start, end);
}

function renderSessionsHarness() {
  const code = sliceBetween('    function isTaskSessionRecordUI(s) {', '    function updateAutoCopyAllButton() {');
  assert.ok(code.includes('function syncSessStatusRail() {'));
  let htmlWrites = 0;
  let htmlValue = '';
  const listEl = {
    scrollTop: 0,
    querySelector: () => null,
    firstElementChild: null,
    lastElementChild: null,
    get innerHTML() { return htmlValue; },
    set innerHTML(value) {
      htmlWrites += 1;
      htmlValue = String(value);
      this.firstElementChild = htmlValue ? { generation: htmlWrites, edge: 'first' } : null;
      this.lastElementChild = htmlValue ? { generation: htmlWrites, edge: 'last' } : null;
    },
  };
  const countEl = { innerHTML: '' };
  const row = { id: 's1', user_id: 'uid-a', title: '会话一', cwd: 'E:\\WorkBabby', spaceId: 'space-work', spaceName: 'WorkBabby', totalBytes: 10, last_activity_at: 2 };
  const state = {
    uid: 'uid-a', list: [row], spaces: [{ id: 'space-work', uid: 'uid-a', name: 'WorkBabby', order: 1, pinned: false, path: 'E:\\WorkBabby', sessionCount: 1 }],
    selected: {}, wsExpanded: {}, minBytes: 0, batchMode: false, autoCopy: null, autoCopyAll: false, totalBytes: 10,
    sharedPool: { enabled: false }, accounts: [],
  };
  const esc = (value) => String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sandbox = {
    sessionsState: state, esc, escAttr: esc, sessTr: (value) => value, fmtHumanTime: () => '刚刚',
    sessionCopySizeText: () => '1 KB', EXPORT_ICON: '<svg class="wbs-sess-export-icon" aria-hidden="true"></svg>',
    sessionCopyCountText: (n) => String(n), shortWs: (w) => String(w || '').split(/[\\/]/).pop() || '',
    updateAutoCopyAllButton() {}, updateAutomationSyncButton() {}, updateSharedPoolButton() {}, updateSessionSummary() {}, bindSessEvents() {},
    sessionsPane: { querySelector: (selector) => (selector === '#wbs-sess-list' ? listEl : selector === '#wbs-sess-count' ? countEl : null) },
    root: {}, toast() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.renderSessions = renderSessions;', sandbox);
  return { sandbox, state, listEl, countEl, writes: () => htmlWrites };
}

test('会话列表整表快照：HTML 未变跳过重写，内容变化或外部覆盖后重新渲染', () => {
  const { sandbox, state, listEl, writes } = renderSessionsHarness();
  sandbox.renderSessions();
  assert.equal(writes(), 1, '首次渲染写入整表');
  const firstHtml = listEl.innerHTML;
  assert.match(firstHtml, /会话一/);

  sandbox.renderSessions();
  sandbox.renderSessions();
  assert.equal(writes(), 1, '相同 HTML 快照不再重建 DOM');
  assert.equal(listEl.innerHTML, firstHtml);

  state.list[0].title = '会话二';
  sandbox.renderSessions();
  assert.equal(writes(), 2, '内容变化后重建');
  assert.match(listEl.innerHTML, /会话二/);

  // 外部（加载中 / 错误提示）把 innerHTML 换掉后，旧快照必须失效，不能误跳过。
  listEl.innerHTML = '<div class="wbs-empty">加载中</div>';
  sandbox.renderSessions();
  assert.equal(writes(), 4, '外部覆盖后重新渲染（含覆盖本身一次写入）');
  assert.match(listEl.innerHTML, /会话二/);

  // 空态分支覆盖后同样清空快照：从空列表回到有会话要真正写回。
  const empty = renderSessionsHarness();
  empty.state.list = [];
  empty.state.spaces = [];
  empty.sandbox.renderSessions();
  assert.equal(empty.writes(), 1, '空态写入一次');
  empty.state.list = [state.list[0]];
  empty.state.spaces = state.spaces;
  empty.sandbox.renderSessions();
  assert.equal(empty.writes(), 2, '空态回到有数据重新渲染');
});

test('滚动条占位与窄档判定改用 ResizeObserver 缓存，重绘不再同步读布局', () => {
  const railSrc = sliceBetween('    function syncSessStatusRail() {', '    function sessSelectedLabel(count) {');
  let reads = 0;
  let listEl;
  const statusRow = { style: {} };
  let listWidth = 300;
  let clientWidth = 286;
  listEl = {
    get offsetWidth() { reads += 1; return listWidth; },
    get clientWidth() { reads += 1; return clientWidth; },
  };
  let observer = null;
  let observes = 0;
  class FakeRO {
    constructor(cb) { this.cb = cb; }
    observe() { observes += 1; }
    disconnect() {}
    fire() { this.cb([]); }
  }
  const sandbox = {
    Math, Number, ResizeObserver: FakeRO,
    sessionsPane: { querySelector: (sel) => (sel === '#wbs-sess-list' ? listEl : sel === '#wbs-sess-status' ? statusRow : null) },
  };
  vm.createContext(sandbox);
  vm.runInContext(railSrc + '\nthis.syncRail = syncSessStatusRail;', sandbox);
  sandbox.syncRail();
  assert.equal(observes, 1, '列表只挂一次 ResizeObserver');
  assert.equal(statusRow.style.paddingRight, '14px', '首次同步量出滚动条宽度');
  const firstReads = reads;
  assert.ok(firstReads >= 2, '首次需要同步量一次');
  observer = sandbox.sessRailObserver || observer;

  sandbox.syncRail();
  sandbox.syncRail();
  assert.equal(reads, firstReads, '后续重绘不再同步读 offsetWidth/clientWidth');
  assert.equal(statusRow.style.paddingRight, '14px');

  // 滚动条消失：观察器回调在布局之后补算，并更新占位。
  clientWidth = 300;
  const beforeCb = reads;
  if (observer && observer.cb) observer.cb();
  else sandbox.syncRail();
  assert.equal(statusRow.style.paddingRight, '', '滚动条消失后清掉右侧占位');
  assert.equal(reads, beforeCb + 2, '观察器回调里才量取尺寸');

  const narrowSrc = sliceBetween('    function syncSessNarrowUI(listEl) {', '    function reanchorSessPop(listEl) {');
  let narrowReads = 0;
  let width = 520;
  const toggles = [];
  const narrowList = {
    className: '',
    get clientWidth() { narrowReads += 1; return width; },
    classList: { toggle(name, on) { toggles.push(name + ':' + !!on); } },
  };
  const narrowSandbox = { Number, ResizeObserver: class { constructor(cb) { narrowSandbox.cb = cb; } observe() {} disconnect() {} } };
  vm.createContext(narrowSandbox);
  vm.runInContext(narrowSrc + '\nthis.syncNarrow = syncSessNarrowUI;', narrowSandbox);
  narrowSandbox.syncNarrow(narrowList);
  assert.equal(narrowReads, 1, '首次量宽一次');
  assert.deepEqual(toggles[toggles.length - 1], 'is-narrow:true');
  narrowSandbox.syncNarrow(narrowList);
  assert.equal(narrowReads, 1, '重绘不再同步读 clientWidth');
  width = 700;
  narrowSandbox.cb();
  assert.deepEqual(toggles[toggles.length - 1], 'is-narrow:false', '窗口变宽后由观察器撤销窄档');
  narrowSandbox.syncNarrow(narrowList);
  assert.equal(narrowReads, 2, '后续重绘仍走缓存');
});

test('模型菜单悬浮重开按签名复用节点，展开态纳入签名', () => {
  const openSrc = sliceBetween('    function openUsageModelMenu(byHover) {', '    // ── 模型悬浮说明');
  assert.doesNotMatch(openSrc, /removeAttribute\('data-sig'\)/, '打开不再清空签名强制重建');
  assert.match(openSrc, /if \(!renderUsageModelMenu\(false\)\) positionUsageModelMenu\(\);/, '内容未变只重新定位');
  const renderSrc = sliceBetween('    function renderUsageModelMenu(force) {', '    function toggleUsageModelRemoved() {');
  assert.match(renderSrc, /conversationUsage\.modelRemovedOpen \? 'removed-open' : 'removed-folded'/, '已删除分组展开态进入签名');
  assert.match(renderSrc, /if \(!force && menu\.getAttribute\('data-sig'\) === sig\) return false;/);
  assert.ok(renderSrc.includes('return true;'), '重建后返回 true');
  const toggleSrc = sliceBetween('    function toggleUsageModelRemoved() {', '    function positionUsageModelMenu() {');
  assert.match(toggleSrc, /renderUsageModelMenu\(true\)/, '手动切换分组仍强制重绘');
});

test('额度浮层节点按 HTML 快照复用，换行但内容相同不重写 innerHTML', () => {
  const src = sliceBetween('    function usageQuotaTipNode() {', '    // ===== 主题 pane');
  let nodeWrites = 0;
  let nodeHtml = '';
  const makeNode = () => {
    const node = {
      className: '', id: '', hidden: true, style: {}, attrs: {}, isConnected: true,
      setAttribute(name, value) { this.attrs[name] = String(value); },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 306, bottom: 100, width: 306, height: 100 }),
    };
    Object.defineProperty(node, 'innerHTML', { get: () => nodeHtml, set: (value) => { nodeWrites += 1; nodeHtml = String(value); } });
    return node;
  };
  const sandbox = {
    esc: String, wbsTranslateString: (value) => value, WBS_LANGUAGE: 'zh', Math, Number,
    fmtCredits: (value) => Number(value).toFixed(2), formatUsageTokens: (value) => String(Math.round(value || 0)),
    CREDIT_ICON: '<svg class="credit-star"></svg>',
    el: () => makeNode(), mountPersistentOverlay() {}, document: { querySelector: () => null },
    window: { innerWidth: 1440, innerHeight: 900 }, conversationUsage: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.showTip = showUsageQuotaTip; this.hideTip = hideUsageQuotaTip;', sandbox);
  const detail = { showFree: true, bars: { free: { percent: 80, remainToken: 160, remainCredit: 0 }, credit: { percent: 75, remainToken: 75, remainCredit: 3 } } };
  const makeRow = (extra) => ({
    getAttribute: (name) => (name === 'data-wbs-quota-detail' ? JSON.stringify(Object.assign({}, detail, extra || {})) : null),
    getBoundingClientRect: () => ({ left: 900, top: 400, right: 1040, bottom: 430, width: 140, height: 30 }),
  });
  sandbox.showTip(makeRow());
  assert.equal(nodeWrites, 1, '首次写入额度浮层');
  assert.match(nodeHtml, /wbs-quota-tip-bars/);
  sandbox.showTip(makeRow());
  assert.equal(nodeWrites, 1, '行节点重建但内容一致时不重写 innerHTML');
  assert.equal(sandbox.conversationUsage.quotaTipRow.getAttribute('data-wbs-quota-detail'), JSON.stringify(detail), '锚点仍更新到新行');
  sandbox.showTip(makeRow({ showFree: false }));
  assert.equal(nodeWrites, 2, '内容变化后重新写入');
  assert.doesNotMatch(nodeHtml, /免费额度/);
});

test('切页签复用页签与面板节点查询结果，不再每次重扫 root', () => {
  const src = sliceBetween('    var wbsTabNodes = null;', '    var tabBtns = root.querySelectorAll');
  let queries = 0;
  const tabs = ['about', 'theme'].map((name) => ({
    getAttribute: () => name, classList: { toggle() {} },
  }));
  const panes = ['about', 'theme', 'account'].map((name) => ({
    getAttribute: () => name, classList: { contains: () => false, toggle() {} },
  }));
  const sandbox = {
    root: { querySelectorAll: (selector) => { queries += 1; return selector === '.wbs-tab' ? tabs : panes; } },
    CAPS: { accounts: false }, closeAccountNotePopover() {}, queueAccountEntryFx() {}, currentThemeId: 'classic',
    syncWallpaperCardVisibility() {}, ensurePaneBuilt: () => false, refreshSessionsSilently() {}, refreshOfficialTaskBadge() {},
    sessionsPane: {}, automationPane: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.switchTab = switchTab;', sandbox);
  sandbox.switchTab('about');
  assert.equal(queries, 2, '首次查询页签与面板各一次');
  sandbox.switchTab('about');
  sandbox.switchTab('about');
  assert.equal(queries, 2, '后续切换复用缓存节点');
});
