'use strict';

// 性能迭代守卫：启动/轮询/悬浮显隐热路径必须保持低开销实现，避免回退到高频全量扫描。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const daemon = read('daemon.js');
const inject = read('inject.js');
const tokens = read('token-stats.js');
const credit = read('credit-usage-store.js');
const launcher = read('win-launcher.js');
const goWindow = read('windows-native/window.go');
const goMain = read('windows-native/main.go');
const app = require('../standalone-app.js');

test('独立应用页面与浮窗在隐藏时跳过主题与状态轮询', () => {
  const panel = app.renderStandaloneApp({ script: '1;', appName: 'WorkBabby', version: '1', buildId: 'b', profileName: 'WorkBuddy' });
  assert.ok(panel.includes("function pollTheme() {\n    // 窗口隐藏或最小化时不请求主题接口"));
  assert.ok(panel.includes("if (document.visibilityState === 'hidden') return;\n    var req = origFetch"));
  assert.ok(panel.includes('setInterval(pollTheme, 600)'));
  const robot = app.renderStandaloneRobot({ appName: 'WorkBabby', profileName: 'WorkBuddy' });
  assert.ok(robot.includes('setInterval(poll, 400)'));
  assert.ok(robot.includes("if (document.visibilityState === 'hidden') return;\n    if (typeof window.wddRobotState"));
  const tip = app.renderStandaloneTip({ script: '1;', appName: 'WorkBabby', version: '1', buildId: 'b', profileName: 'WorkBuddy' });
  assert.ok(tip.includes("if (document.visibilityState === 'hidden') return;\n    fetch('/panel/theme'"));
});

test('守护进程主题载荷按文件指纹缓存 面板页面支持 gzip 且缓存压缩结果', () => {
  assert.ok(daemon.includes('function standaloneThemeFileStamp('));
  assert.ok(daemon.includes("if (standaloneThemeMemo.payload && standaloneThemeMemo.key === key) return standaloneThemeMemo.payload;"));
  assert.ok(daemon.includes('function sendPanelHtmlResponse(req, res, html)'));
  assert.ok(daemon.includes("'Content-Encoding': 'gzip'") && daemon.includes('panelHtmlGzipMemo'));
  assert.ok(daemon.includes('sendPanelHtmlResponse(req, res, html);'));
  // 浮窗路由与面板路由一样必须在响应后 return，否则会继续落到 404 写头触发 ERR_HTTP_HEADERS_SENT。
  const tipRoute = daemon.indexOf("req.url === '/panel/tip'");
  assert.ok(tipRoute > 0 && /sendPanelHtmlResponse\(req, res, html\);\n\s*return;/.test(daemon.slice(tipRoute, tipRoute + 2600)));
  assert.ok(daemon.includes('const zlib = require(\'zlib\');'));
  // 签到缓存与存储预热：按 mtime+size 复用并延后到首屏之后
  assert.ok(daemon.includes('checkinCacheMemo') && daemon.includes('mtimeMs === stat.mtimeMs && checkinCacheMemo.size === stat.size'));
  assert.ok(daemon.includes('}, 8000);'));
});

test('token 统计缓存与目录遍历在内存复用 不再每次请求重读解析大缓存', () => {
  assert.ok(tokens.includes('tokenCacheMemo') && tokens.includes('tokenWalkMemo'));
  assert.ok(tokens.includes("tokenCacheMemo.mtimeMs === stat.mtimeMs && tokenCacheMemo.size === stat.size"));
  assert.ok(tokens.includes('skipEntriesFilter'));
});

test('限流读取接口不做无条件写库 过期清理按分钟节流', () => {
  assert.ok(credit.includes('rateLimitCleanupAt'));
  assert.ok(credit.includes('clock - rateLimitCleanupAt >= 60 * 1000'));
  assert.ok(credit.includes('AND NOT ((m.reset_at IS NOT NULL AND m.reset_at <= ?)'));
});

test('注入脚本热路径轮询与死区判定已降载', () => {
  assert.ok(inject.includes("if (!alive || debugPanel.style.display !== 'block') return;"));
  assert.ok(inject.includes('wbsLitePollGap(1200)'));
  assert.ok(inject.includes("if (document.visibilityState === 'hidden') return;\n        if (c.controller)"));
  assert.ok(inject.includes("if (document.visibilityState === 'hidden' || wbsLiteModeActive()) return;\n          refreshModelIcons(false);"));
  assert.ok(inject.includes('AUTO_REFRESH_MS * 2'));
  assert.ok(inject.includes("if (!automationStop || !fab || automationStop.hidden) return;\n      if (document.visibilityState === 'hidden') return;"));
  // 低负载一次性停住无限动画；弹窗拖动去掉无效 will-change
  assert.ok(inject.includes('animation-iteration-count:1!important'));
  assert.ok(!inject.includes('will-change:left,top'));
  // 安全死区先做并集包围盒快速拒绝
  assert.ok(inject.includes('合并包围盒快速拒绝'));
  // 液罐焦点监听改成具名处理器并在销毁时摘除
  assert.ok(inject.includes('usageTankOnBlur') && inject.includes("removeEventListener('blur', usageTankOnBlur)"));
  // 中文界面跳过 i18n 全量遍历与整页 MutationObserver 复扫
  assert.ok(inject.includes("if (WBS_LANGUAGE !== 'en') return;"));
  const i18nObsStart = inject.indexOf('i18nObserver = new MutationObserver(function (records) {');
  assert.ok(i18nObsStart > 0 && inject.slice(i18nObsStart, i18nObsStart + 400).includes("if (WBS_LANGUAGE !== 'en') return;"));
});

test('启动器身份读取按文件指纹缓存 状态轮询间隔缩短', () => {
  assert.ok(launcher.includes('daemonIdentityMemo'));
  assert.ok(launcher.includes('if (attempt > 0) await sleep(100);'));
});

test('Windows 原生壳 presence 轮询与悬浮显隐热路径降载', () => {
  assert.ok(goWindow.includes('standaloneTickPidPaths') && goWindow.includes('standaloneTickHostNames') && goWindow.includes('standaloneTickForeign'));
  assert.ok(goWindow.includes('standaloneForeignCached') && goWindow.includes('standaloneProcessPath'));
  assert.ok(goMain.includes('configuredTargetCache') && goMain.includes('readConfiguredTarget(profile, file)'));
  assert.ok(goMain.includes('buffer := make([]uint16, 1024)'));
  // 隐藏宿主最小化判断先复用可用主窗口 不再每 tick 全量枚举
  assert.ok(goWindow.includes('if standaloneHostWindowUsable(standaloneHostWindowHandle, profile) {\n\t\treturn false\n\t}'));
  // 已 reveal 且渲染可见时不再重复 IsVisible 双切
  assert.ok(goWindow.includes('if revealed != nil && *revealed && standaloneWebViewRendered(hwnd) {\n\t\treturn\n\t}'));
  // 浮窗不再启动即串行创建 预热计时器按个创建
  assert.ok(goWindow.includes('func standaloneCreateTipSlot(') && goWindow.includes('func standaloneCreateNextTip('));
  assert.ok(goWindow.includes('standaloneTipWarmTimerID'));
  assert.ok(goWindow.includes("procSetTimer.Call(robotHandle, standaloneTipWarmTimerID, 900, 0)"));
  // 悬浮触发的浮窗检查无可见槽位时直接返回
  assert.ok(goWindow.includes("if standalonePanelHwnd == 0 || !standalonePanelVisible {\n\t\treturn\n\t}\n\tslots := standaloneTipSlots()"));
  // 主题轮询降频与初始元信息并行获取
  assert.ok(goWindow.includes('time.NewTicker(2500 * time.Millisecond)'));
  assert.ok(goWindow.includes('metaWG.Add(2)'));
});
