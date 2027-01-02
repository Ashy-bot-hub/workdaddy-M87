'use strict';
// 面板与「模型限制」浮层排版守卫：两行摘要、单行账号摘要、标题口径、高度拖拽与浮层退出窗口拖拽区。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
function cssRule(selector) {
  const needle = selector + '{';
  const start = injectSource.indexOf(needle);
  assert.notEqual(start, -1, `找不到样式规则 ${selector}`);
  const end = injectSource.indexOf('}', start);
  assert.notEqual(end, -1, `样式规则 ${selector} 未闭合`);
  return injectSource.slice(start + needle.length, end);
}

test('模型限制摘要紧凑单行圆环排布，主题色跟随且免费额度用健康绿标签', () => {
  const row = injectSource.slice(injectSource.indexOf('.wbs-model-rate-limit-detail,.wbs-model-rate-limit-summary-row{'),
    injectSource.indexOf('.wbs-model-rate-limit-detail,.wbs-model-rate-limit-summary-row{') + 160);
  assert.match(row, /display:grid/);
  assert.match(row, /grid-template-columns:36px minmax\(0,1fr\) auto/);
  assert.match(cssRule('.wbs-status-popover.is-rate-limit-summary'), /width:340px/);
  assert.match(cssRule('.wbs-status-popover.is-rate-limit-summary'), /overflow:hidden/, '汇总浮层外层不滚动，由列表区负责滚动');
  const summaryList = cssRule('.wbs-model-rate-limit-summary-list');
  assert.match(summaryList, /max-height:230px;overflow-x:hidden;overflow-y:auto/, '汇总超出一屏高度限制 与积分到期分布一致滚动查看');
  assert.ok(injectSource.includes('<div class="wbs-model-rate-limit-summary-list">'), '汇总账号列表包在独立滚动容器内');
  const cardStart = injectSource.indexOf('.wbs-model-rate-limit-summary-row{min-height:');
  const cardRule = injectSource.slice(cardStart, injectSource.indexOf('}', cardStart));
  assert.match(cardRule, /min-height:40px;box-sizing:border-box;margin-top:2px;padding:2px 8px/, '汇总行收紧上下间距不留大块空白');
  assert.match(cssRule('.wbs-model-rate-limit-account-group'), /padding:3px 0 0/, '账号分组间距收紧');
  assert.match(cssRule('.wbs-limit-ring'), /width:36px;height:36px/);
  const head = cssRule('.wbs-model-rate-limit-summary-head .wbs-model-rate-limit-model');
  for (const part of ['min-width:0', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) assert.ok(head.includes(part), part);
  const detail = cssRule('.wbs-model-rate-limit-detail .wbs-model-rate-limit-model');
  for (const part of ['overflow:hidden', 'text-overflow:ellipsis']) assert.ok(detail.includes(part), part);
  assert.doesNotMatch(injectSource, /class="wbs-model-rate-limit-model" title=/);
  assert.match(injectSource, /wbs-model-rate-limit-summary-head"><b class="wbs-model-rate-limit-model"/);
  assert.doesNotMatch(injectSource, /wbs-model-rate-limit-summary-meta/, '冗余倒计时行已移除');
  assert.match(injectSource, /modelLimitRingHtml\(record, now\)/, '限流行带圆环倒计时');
  assert.match(cssRule('.wbs-limit-ring-arc'), /stroke:var\(--wb-button-primary-bg,var\(--wbs-credit-theme-color,var\(--wbs-primary\)\)\)/, '圆环与其他 UI 功能同源跟随宿主主题色');
  assert.match(injectSource, /:is\(\.wbs-root,\.wbs-status-popover,\.wbs-credit-summary-popover,\.wbs-account-note-popover\)\{--wbs-credit-theme-color:var\(--wb-button-primary-bg\)\}/, '浮层内主题色变量同源覆盖');
  assert.doesNotMatch(injectSource, /\.wbs-limit-kind-tag\{/, '非免费额度不显示标签');
  assert.doesNotMatch(injectSource, /\.wbs-limit-ring-arc\.is-free/, '免费额度不做独立红环');
  assert.match(cssRule('.wbs-limit-kind-tag.is-free'), /color:#1f7a45;background:rgba\(52,168,83,\.14\)/, '绿色标签与账号健康标签同色');
  assert.match(injectSource, /html\.cb-dark \.wbs-limit-kind-tag\.is-free:not\(:where\(\[data-wbs-appearance="light"\] \*,\.wbs-panel-light \*\)\)[^{]*\{color:#7ad39a;background:rgba\(52,168,83,\.2\)/, '深色主题与浅色浮层自适应');
});
test('账号卡片标题行放手机号与连登圆环，摘要行只留有效期，签到胶囊已移除', () => {
  assert.doesNotMatch(injectSource, /wbs-meta wbs-secondary-row/);
  assert.doesNotMatch(injectSource, /\.wbs-secondary-row\{/);
  assert.match(injectSource, /function creditBlockHtml\(credits, segments, account, metaHtml\)/);
  assert.match(injectSource, /'<div class="wbs-credit-line">' \+ left \+ \(right \|\| ''\) \+ meta \+ '<\/div>'/);
  const start = injectSource.indexOf('function accountMetaCellsHtml');
  const metaCells = injectSource.slice(start, injectSource.indexOf('function nearestCreditExpiry', start));
  assert.doesNotMatch(metaCells.split('function accountPhoneCellHtml')[0], /wbs-phone-cell/, '摘要行不再放手机号');
  assert.match(metaCells, /function accountMetaCellsHtml\(account\)[\s\S]*class="wbs-mi wbs-token-cell/);
  assert.match(metaCells, /function accountPhoneCellHtml\(account\)[\s\S]*class="wbs-mi wbs-phone-cell/);
  assert.equal((injectSource.match(/creditBlockHtml\([^;]*?accountMetaCellsHtml\(account\)\)/g) || []).length, 2);
  assert.match(injectSource, /var metaCells = accountMetaCellsHtml\(a\);/);
  const renderStart = injectSource.indexOf('var phoneCell = ');
  assert.ok(renderStart > 0, '标题行渲染手机号');
  const renderSlice = injectSource.slice(renderStart, injectSource.indexOf('list.appendChild(card);', renderStart));
  assert.match(renderSlice, /var phoneCell = accountPhoneCellHtml\(a\);/, '无备注时标题用手机号占位的卡片也在圆环左侧展示手机号');
  assert.match(renderSlice, /\+ badge \+ phoneCell \+ dailyRingsHtml\(a\) \+ badgeHtml/, '手机号在连登圆环左侧');
  assert.ok(metaCells.includes('data-copy-id="'), '手机号 / UIN 带完整号码供点击复制');
  assert.ok(injectSource.includes("list.querySelectorAll('.wbs-phone-cell[data-copy-id]').forEach"), '点击手机号直接复制完整号码');
  assert.doesNotMatch(injectSource, /checkinBadgeHtml/, '账号卡不再渲染签到胶囊');
  assert.doesNotMatch(injectSource, /wbs-checkin-slot/, '账号卡不再保留签到槽位');
  assert.match(cssRule('.wbs-card'), /padding:8px 12px/);
  const row1 = cssRule('.wbs-row1');
  assert.match(row1, /margin-bottom:4px/);
  assert.match(row1, /min-height:22px/);
  const line = cssRule('.wbs-credit-line');
  assert.match(line, /justify-content:flex-start/);
  assert.match(line, /margin-bottom:5px/);
  assert.match(cssRule('.wbs-phone-cell'), /gap:4px/);
  assert.doesNotMatch(cssRule('.wbs-phone-cell'), /margin-right:auto/);
  assert.match(injectSource, /\.wbs-name-group \.wbs-phone-cell\{[^}]*color:var\(--wb-icon-tertiary/);
  assert.match(cssRule('.wbs-mi'), /line-height:1\.35/);
  assert.match(cssRule('.wbs-daily-rings'), /width:26px;height:26px/);
  assert.match(injectSource, /wbs-daily-streak-label\.is-loading \.wbs-streak-ring-fill\{animation:wbs-streak-ring-spin/, '连登读取中显示旋转圆环加载弧');
  assert.ok(injectSource.includes('function syncRingControl('), '圆环仅在内容变化时重绘，避免重启动画');
  assert.ok(injectSource.includes('__wbsHtml !== html'), '积分与健康徽标未变化时不重建 DOM');
  assert.match(injectSource, /function setupFlowPopover\(\)/);
  assert.match(injectSource, /setupFlowPopover\(\);/);
  assert.match(cssRule('.wbs-status-popover.is-pinned'), /outline:1\.5px solid var\(--wb-button-primary-bg/);
  assert.match(injectSource, /\.wbs-flow-tag\{display:inline-flex[^}]*border-radius:999px/);
  assert.match(cssRule('.wbs-flow-tag .wbs-flow-plus'), /color:var\(--wbs-flow-gain\)/);
  assert.match(cssRule('.wbs-flow-tag .wbs-flow-minus'), /color:var\(--wbs-flow-danger\)/);
  assert.match(cssRule('.wbs-acct-toolbar'), /flex-wrap:nowrap/);
  assert.doesNotMatch(injectSource, /@media\(max-width:600px\)\{\.wbs-acct-toolbar\{flex-wrap:wrap/);
  assert.match(injectSource, /data-flow-kind="summary"/);
  assert.match(injectSource, /\.wbs-flow-tag\{display:inline-flex;align-items:center;flex:0 0 auto/);
  assert.match(cssRule('.wbs-total-pill'), /flex-direction:column/);
  assert.match(injectSource, /class="wbs-total-pill wbs-flow-tag wbs-flow-summary"/, '整个总积分胶囊都是今日明细触发按钮');
  assert.ok(injectSource.includes('.wbs-acct-summary .wbs-total-pill:hover,.wbs-acct-summary .wbs-total-pill[aria-expanded="true"]{background:transparent}') && !injectSource.includes('.wbs-total-pill:hover,.wbs-acct-summary .wbs-total-pill[aria-expanded="true"]{background:color-mix'), '总积分胶囊悬停与展开均不出现背景');
  assert.match(injectSource, /slot: 'ratelimit',[\s\S]{0,120}placement: 'below'/, '模型限流徽标浮层向下展开 与积分到期分布一致');
  assert.match(injectSource, /slot: 'ratelimit-summary',[\s\S]{0,120}placement: 'below'/, '模型限流汇总浮层向下展开 与积分到期分布一致');
  assert.match(injectSource, /placement === 'top' \|\| placement === 'above'/, '积分明细与有效期浮层空间不足也不翻到下方');
  assert.match(cssRule('.wbs-account-note-popover.is-pinned'), /outline:1\.5px solid var\(--wb-button-primary-bg/);
  assert.match(injectSource, /if \(pinned\) return;/, '固定后悬停不再抢占浮层');
  assert.match(injectSource, /function animateFlowTags\(root(?:, duration)?\)/, '收益与消耗数字滚动');
  assert.match(injectSource, /animateFlowTags\(card\)/, '单元格刷新时触发滚动');
  assert.match(injectSource, /wbs-tip-pinned/, '外挂浮窗同步固定描边');
  assert.match(cssRule('.wbs-flow-ico'), /color:var\(--wb-color-text-primary/);
  assert.doesNotMatch(injectSource, /FLOW_MODEL_COLORS|wbs-flow-src-|wbs-flow-chip/);
  assert.match(cssRule('.wbs-status-popover.is-flow.is-dual'), /width:404px/);
  assert.match(cssRule('.wbs-credit-line .wbs-token-cell'), /margin-left:auto/);
  assert.match(injectSource, /placement === 'top'/);
  assert.match(injectSource, /data-flow-uid/);
  const growPop = injectSource.slice(injectSource.indexOf('function dailyProgressPopoverHtml'), injectSource.indexOf('function updateDailyProgressCells'));
  assert.ok(!growPop.includes('去完成') && !growPop.includes('wbs-growth-task-section') && !growPop.includes('data-wbs-growth-official'), '成长浮层不再渲染成长任务与官方跳转链接');
  assert.ok(growPop.includes('class="wbs-buddy-ico"'), 'Buddy 旅行行显示 Buddy 图标');
  assert.ok(!injectSource.includes('wbs-flow-foot') && !injectSource.includes('收益已计入余额'), '今日明细底部说明小字已移除');
});

test('账号标题备注优先显示手机号，设置弹窗不显示原始 uid', () => {
  const start = injectSource.indexOf('function accountDisplayName');
  assert.notEqual(start, -1);
  const fn = injectSource.slice(start, start + 1200);
  assert.match(fn, /var note = String\(account\.note \|\| ''\)\.trim\(\);/);
  assert.match(fn, /var label = note \|\| phone/);
  assert.match(fn, /looksOfficiallyMasked\(nickname\)/);
  assert.match(injectSource, /nameEl\.textContent = accountDisplayName\(updated, state\.mask\)/);
  assert.doesNotMatch(injectSource, /var name = a\.nickname \|\| '未命名';/);
});
test('面板高度可拖动并落盘，重开沿用同一高度', () => {
  assert.match(injectSource, /<div class="wbs-panel">',\s*\n\s*'<div class="wbs-panel-resize"/);
  const rule = cssRule('.wbs-panel-resize');
  assert.match(rule, /cursor:ns-resize/);
  assert.match(rule, /touch-action:none/);
  assert.match(injectSource, /applyPanelHeight\(startHeight \+ drag\.y - event\.clientY, false\)/);
  assert.match(injectSource, /var PANEL_HEIGHT_KEY = 'wbs-panel-height-v1'/);
  assert.match(injectSource, /localStorage\.setItem\(PANEL_HEIGHT_KEY, String\(next\)\)/);
  assert.match(injectSource, /function readPanelHeight\(\)[\s\S]{0,200}clampPanelHeight\(raw\)/);
  assert.match(injectSource, /Math\.round\(window\.innerHeight - 110\)/);
  assert.match(injectSource, /handle\.addEventListener\('dblclick'[\s\S]{0,200}PANEL_HEIGHT_DEFAULT, true\)/);
  assert.match(injectSource, /handle\.addEventListener\('keydown'[\s\S]{0,240}ArrowUp/);
});
test('面板拉高后各页吃满高度，顶栏与浮层退出窗口拖拽区', () => {
  const body = cssRule('.wbs-body');
  assert.match(body, /flex:1 1 0%/);
  assert.match(body, /min-height:0/);
  assert.doesNotMatch(body, /height:calc\(/);
  assert.match(cssRule('.wbs-head'), /flex:0 0 auto/);
  assert.match(cssRule('.wbs-tabs'), /flex:0 0 auto/);
  assert.ok(!injectSource.includes('.wbs-body{max-height:calc(min(78vh'));
  assert.ok(injectSource.includes("'.wbs-body{max-height:none}'"));
  assert.ok(injectSource.includes('.wbs-body:has(>[data-pane="account"].active){max-height:none;overflow:hidden}'));
  const pane = cssRule('.wbs-pane.active');
  for (const part of ['flex-direction:column', 'height:100%', 'min-height:0']) assert.ok(pane.includes(part), part);
  assert.ok(!injectSource.includes("panel.style.height = '650px'"));
  assert.ok(!injectSource.includes('lockPanelHeight'));
  assert.match(injectSource, /document\.documentElement\.setAttribute\('data-wbs-panel-open', '1'\)/);
  assert.match(injectSource, /document\.documentElement\.removeAttribute\('data-wbs-panel-open'\)/);
  const dragRule = injectSource.match(/html\[data-wbs-panel-open="1"\][^']*\{[^}]*\}/);
  assert.ok(dragRule);
  for (const needle of ['#workbuddy-menubar-container', '.workbuddy-topbar', '.part.titlebar', '-webkit-app-region:no-drag!important']) assert.ok(dragRule[0].includes(needle), needle);
  assert.match(injectSource, /listen\(document, 'pointerdown', closePanelOnOutsidePointerDown, true\)/);
  for (const selector of ['.wbs-root', '.wbs-fab', '.wbs-panel']) {
    const rule = cssRule(selector);
    assert.match(rule, /-webkit-app-region:no-drag/);
    assert.match(rule, /app-region:no-drag/);
  }
  assert.match(injectSource, /\.wbs-automation-stop\{position:fixed;z-index:2147483647;-webkit-app-region:no-drag;app-region:no-drag;/);
});

test('连续登录档位改为按 28 天刻度的里程碑轨并跟随主题变量', () => {
  assert.ok(injectSource.includes('function growthStreakTrackHtml('), '里程碑轨渲染函数');
  assert.ok(!injectSource.includes('growthStreakTierHtml(') && !injectSource.includes('.wbs-growth-tier{'), '旧三行档位样式移除');
  const slice = injectSource.slice(injectSource.indexOf('function growthStreakTierRewardParts('), injectSource.indexOf('function dailyProgressPopoverHtml('));
  for (const needle of ["unit: '积分'", "unit: '能量'", "unit: '补登卡'", "unit: '抽奖'", 'streakRewardIcon(', 'return CREDIT_ICON', 'wbs-streak-reward', "'</b><span>'", 'data-wbs-streak-claim', 'is-claimable', 'is-claimed', 'is-next', 'is-last', '今天', '还差 ']) {
    assert.ok(slice.includes(needle), needle);
  }
  assert.match(slice, /grid-template-columns:/, '节点按天数比例分列落位');
  assert.ok(!slice.includes("item.days + ' 天'"), '档位名称只显示档位，不显示多少天');
  assert.match(slice, /wbs-streak-name"><i>' \+ esc\(tierName\) \+ '<\/i><\/span>' \+ stateHtml/, '档位名在状态之前');
  assert.match(injectSource, /wbs-daily-action-lbl">' \+ streakRewardIcon\('box'\) \+ '开启盲盒<\/span>/, '开启盲盒带对应图标');
  assert.match(injectSource, /wbs-daily-action-lbl">' \+ streakRewardIcon\('chances'\) \+ '待抽奖<\/span>/, '待抽奖带对应抽奖图标');
  assert.ok(injectSource.includes('.wbs-status-popover.is-daily{width:460px'), '成长浮层收窄到 460');
  assert.ok(injectSource.includes('payload.width = 460;'), '成长外挂浮窗宽度同步收窄');
  const cssStart = injectSource.indexOf('.wbs-growth-rewards{');
  const css = injectSource.slice(cssStart, injectSource.indexOf('.wbs-growth-tier-claim{', cssStart));
  for (const name of ['--wb-button-primary-bg', '--wb-button-primary-fg', '--wb-bg-popover', '--wb-color-text-primary', '--wb-color-text-secondary', '--wb-icon-tertiary', '--wb-border-subtle']) {
    assert.ok(css.includes('var(' + name), name);
  }
  assert.ok(css.includes('.wbs-streak-slot.is-claimed .wbs-streak-dot') && css.includes('18%,var(--wb-bg-popover,#fff))'), '已领取圆点不透明且对勾跟随主题文字色');
  assert.ok(css.includes('.wbs-streak-rewards{display:flex;flex-direction:column') && css.includes('.wbs-streak-reward svg{'), '奖励改为图标加文字纵向整齐排版');
  assert.ok(css.includes('.wbs-streak-reward b{') && css.includes('.wbs-streak-reward span{'), '数量加粗 单位保留文字');
  assert.ok(css.includes('.wbs-streak-reward svg{') && css.includes('.wbs-growth-rewards-head em svg{') && css.includes('var(--wb-button-primary-bg,#1f1f1f)}'), '奖励与补登卡图标使用主题色');
  assert.ok(css.includes('.wbs-streak-reward{display:inline-flex;align-items:center;gap:3px;height:19px;padding:0 6px 0 5px;border-radius:999px;background:color-mix'), '奖励是图标融合文字的胶囊');
  assert.ok(css.includes('.wbs-growth-rewards-head em{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px 0 6px;border-radius:999px;background:color-mix'), '补登卡胶囊与奖励同款');
  assert.ok(css.includes('.wbs-streak-name{display:inline-flex') && css.includes('font-size:12px;font-weight:650'), '档位名作为列标题加粗');
  // 今日活跃状态：已活跃圆环主题浅底高亮，确认未活跃才置灰；读取中保持主题色并轻微呼吸提示。
  assert.ok(injectSource.includes('.wbs-daily-rings.is-login-today{background:color-mix(in srgb,var(--wbs-liquid-fill) 15%,transparent)'), '今日已活跃圆环主题浅底高亮');
  assert.ok(injectSource.includes('.wbs-daily-rings.is-activity-inactive .wbs-streak-ring-fill{stroke:color-mix(in srgb,var(--wb-color-text-secondary,#5f6368) 42%,transparent)}'), '今日未活跃圆环弧线置灰');
  assert.ok(injectSource.includes('.wbs-daily-rings.is-activity-inactive .wbs-streak-label{color:var(--wb-icon-tertiary,#999)}'), '今日未活跃圆环数字置灰');
  assert.ok(!injectSource.includes('.wbs-daily-rings:not(.is-login-today)'), '读取中不能按未活跃置灰');
  assert.ok(injectSource.includes('@keyframes wbs-activity-pulse') && injectSource.includes('.wbs-daily-rings.is-activity-loading .wbs-streak-ring-fill'), '读取中显示呼吸提示');
  assert.ok(injectSource.includes("todayTag = '<em class=\"wbs-streak-today-tag'") && injectSource.includes('今日已活跃') && injectSource.includes('今日未活跃'), '成长弹层标题显示今日活跃状态');
  assert.ok(injectSource.includes('opts.todayActive === false') && injectSource.includes('is-today-idle'), '成长弹层今天标记随未活跃置灰');
  assert.ok(injectSource.includes('.wbs-growth-rewards-head em.wbs-streak-today-tag{') && injectSource.includes('.wbs-streak-track.is-today-idle .wbs-streak-now{'), '今日状态标签与置灰今天标记样式');
});

test('悬浮窗安全死区：死区内移动保持 移出立即关闭 不再用定时延时', () => {
  const start = injectSource.indexOf('// ===== 悬浮窗安全死区 =====');
  const end = injectSource.indexOf('    function positionStatusPopover(anchor, placement, popup) {', start);
  assert.ok(start > 0 && end > start, '安全死区代码切片必须可定位');
  const listeners = {};
  const sandbox = {
    window: {}, document: {},
    listen(target, type, fn) { listeners[type] = fn; },
    Math, Number, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end) + '\nthis.corridor = hoverCorridor; this.hull = hoverCorridorInsideHull;', sandbox);
  const anchorRect = { left: 100, top: 100, right: 140, bottom: 130, width: 40, height: 30 };
  const popupRect = { left: 180, top: 80, right: 420, bottom: 320, width: 240, height: 240 };
  const anchor = { isConnected: true, getBoundingClientRect: () => anchorRect };
  const popup = { isConnected: true, hidden: false, getBoundingClientRect: () => popupRect };
  let closed = 0;
  const session = sandbox.corridor.add({
    isOpen: () => !popup.hidden,
    getAnchor: () => anchor,
    getPopup: () => popup,
    closeNow: () => { closed += 1; popup.hidden = true; },
  });
  const move = (x, y) => listeners.pointermove({ type: 'pointermove', clientX: x, clientY: y });
  assert.equal(sandbox.hull(160, 100, anchorRect, popupRect), true, '触发项与浮窗之间的死区判定');
  assert.equal(sandbox.hull(40, 40, anchorRect, popupRect), false, '远离死区的点不保护');
  move(160, 100); assert.equal(closed, 0, '指针在死区内移动保持悬浮窗');
  move(200, 200); assert.equal(closed, 0, '指针进入浮窗保持显示');
  move(60, 240); assert.equal(closed, 1, '指针移出死区立即关闭 无定时延时');
  assert.ok(injectSource.includes('hoverCorridor.leave(hoverSession, event)'), '各浮层离开事件统一交安全死区判定');
  assert.ok(!injectSource.includes('hideTimer = setBuildTimeout(hide, 160)'), '积分到期分布不再用延时隐藏');
  assert.ok(!injectSource.includes("hideTimer = setBuildTimeout(function () {\n            if (popup && popup.matches && popup.matches(':hover'))"), '模型限流与今日明细不再用延时隐藏');
});
