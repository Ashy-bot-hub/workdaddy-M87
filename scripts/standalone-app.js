'use strict';

// 独立应用页面：面板窗口内嵌完整面板脚本，悬浮机器人单独一个透明小窗。
// 窗口本身可拖拽缩放（系统原生命中），页面只负责样式 主题与标题栏按钮，不再用固定大窗加窗口区域模拟。

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
  ));
}

// 内联脚本里出现 </script 会提前闭合标签，转义后仍是合法 JS（字符串 模板 正则里都成立）。
function inlineScriptSafe(script) {
  return String(script || '').replace(/<\/script/gi, '<\\/script');
}

// 内联 JSON 防止 </script 与行分隔符破坏脚本上下文。
function safeJsonForScript(value) {
  return JSON.stringify(value == null ? null : value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// 宿主（WorkBuddy / CodeBuddy）官方深浅色令牌 独立页面没有宿主 直接复用同一套取值
// 深色是宿主界面的深灰 #1f1f1f 而不是纯黑 浅色是宿主白底黑字 顶部标题栏也取这里的背景色与文字色
const HOST_DARK_COLORS = {
  '--wb-bg-primary': '#1f1f1f', '--wb-bg-secondary': '#292929', '--wb-bg-tertiary': '#242424', '--wb-bg-popover': '#242424', '--wb-bg-input': '#1f1f1f',
  '--wb-bg-hover': 'color-mix(in srgb,#fff 6%,transparent)', '--wb-bg-hover-light': 'color-mix(in srgb,#fff 8%,transparent)', '--wb-bg-active': '#ffffff1a', '--wb-bg-overlay': '#0009',
  '--wb-border-subtle': 'color-mix(in srgb,#fff 6%,transparent)', '--wb-border-default': 'color-mix(in srgb,#fff 14%,transparent)', '--wb-border-hover': '#ffffff33', '--wb-border-strong': '#262626',
  '--wb-color-border-primary': '#262626', '--wb-color-border-secondary': '#3a3a3a', '--wb-color-border-solid': '#3d3d3d',
  '--wb-color-text-primary': '#ffffff', '--wb-color-text-secondary': '#ffffffa6', '--wb-color-text-tertiary': '#ffffff80', '--wb-color-text-disabled': '#ffffff59',
  '--wb-color-text-solid': '#ffffff', '--wb-color-text-brand-default': '#e6e6eb',
  '--wb-icon-primary': '#ffffffe6', '--wb-icon-default': '#ffffffe6', '--wb-icon-secondary': '#ffffffb3', '--wb-icon-tertiary': '#ffffff80',
  '--wb-text-strong': '#ffffff', '--wb-text-medium': '#ffffffa6', '--wb-text-muted': '#ffffff59', '--wb-text-weak': '#ffffff80',
  '--wb-button-primary-bg': '#ffffffe6', '--wb-button-primary-fg': '#000000e6', '--wb-button-primary-bg-hover': '#ffffffbf', '--wb-button-primary-bg-disabled': '#ffffff33', '--wb-button-primary-fg-disabled': '#000000e6',
  '--wb-status-success': '#24c46c', '--wb-status-warning': '#c3671c', '--wb-status-error': '#a31717', '--wb-status-info': '#22cba8',
  '--wb-card-bg': '#1f1f1f', '--wb-kb-tabs-container-bg': '#242424', '--wb-kb-tabs-container-border': '#262626', '--wb-brand-primary': '#ffffff',
};

const HOST_LIGHT_COLORS = {
  '--wb-bg-primary': '#ffffff', '--wb-bg-secondary': '#f7f7f7', '--wb-bg-tertiary': '#ebebeb', '--wb-bg-popover': '#ffffff', '--wb-bg-input': '#ffffff',
  '--wb-bg-hover': 'color-mix(in srgb,#000 5%,transparent)', '--wb-bg-hover-light': '#f2f2f2', '--wb-bg-active': 'color-mix(in srgb,#000 8%,transparent)', '--wb-bg-overlay': '#0006',
  '--wb-border-subtle': '#f2f2f2', '--wb-border-default': 'color-mix(in srgb,#000 8%,transparent)', '--wb-border-hover': '#00000029', '--wb-border-strong': '#e6e6e6',
  '--wb-color-border-primary': '#e6e6e6', '--wb-color-border-secondary': '#ebebeb', '--wb-color-border-solid': '#dedede',
  '--wb-color-text-primary': '#000000', '--wb-color-text-secondary': '#000000b3', '--wb-color-text-tertiary': '#00000080', '--wb-color-text-disabled': '#0000004d',
  '--wb-color-text-solid': '#000000', '--wb-color-text-brand-default': '#33333a',
  '--wb-icon-primary': '#000000e6', '--wb-icon-default': '#000000e6', '--wb-icon-secondary': '#000000b3', '--wb-icon-tertiary': '#00000080',
  '--wb-text-strong': '#000000', '--wb-text-medium': '#000000b3', '--wb-text-muted': '#0000004d', '--wb-text-weak': '#00000080',
  '--wb-button-primary-bg': '#000000e6', '--wb-button-primary-fg': '#ffffff', '--wb-button-primary-bg-hover': '#000000bf', '--wb-button-primary-bg-disabled': '#00000033', '--wb-button-primary-fg-disabled': '#ffffff',
  '--wb-status-success': '#0cbf5b', '--wb-status-warning': '#ff7800', '--wb-status-error': '#f64041', '--wb-status-info': '#00c29a',
  '--wb-card-bg': '#ffffff', '--wb-kb-tabs-container-bg': '#f7f7f7', '--wb-kb-tabs-container-border': '#ebebeb', '--wb-brand-primary': '#000000',
};

function tokensToCss(colors, scheme) {
  const parts = ['color-scheme:' + scheme];
  for (const key of Object.keys(colors)) parts.push(key + ':' + colors[key]);
  return parts.join(';') + ';';
}
const DARK_TOKENS = tokensToCss(HOST_DARK_COLORS, 'dark');
const LIGHT_TOKENS = tokensToCss(HOST_LIGHT_COLORS, 'light');

// 悬浮机器人外观样式：面板窗口与机器人小窗共用同一份规则（白色默认 黑色可选）。
const ROBOT_CSS = `/* 悬浮机器人按旧版 .wbs-fab 原样实现：2 倍尺寸绘制后整体 scale(0.5) 并开启 will-change 合成缩放
   身体 82x64 圆角 22 天线 6x16 圆点 10x10 眼睛 12x18 圆角 6 间距 14 投影滤镜挂在身体本体上 */
#wdd-robot{display:block;position:fixed;left:0;top:0;width:57px;height:57px;right:auto;bottom:auto;z-index:2147483647;pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;--wdd-robot-shell:#fff;--wdd-robot-eye:#111;--wdd-robot-rim:rgba(0,0,0,.14)}
html[data-wbs-robot-style="black"] #wdd-robot{--wdd-robot-shell:#111;--wdd-robot-eye:#fff;--wdd-robot-rim:rgba(255,255,255,.14)}
#wdd-robot .wdd-robot-pet{position:absolute;left:9px;top:16px;width:82px;height:64px;transform:scale(0.5);transform-origin:0 0;will-change:transform;cursor:grab;transition:transform .22s cubic-bezier(.22,1,.36,1)}
#wdd-robot:active .wdd-robot-pet{transform:scale(0.5) translate(2px,2px)}
#wdd-robot.is-dragging{cursor:grabbing}
#wdd-robot .wdd-robot-click{position:relative;transition:transform .22s cubic-bezier(.22,1,.36,1)}
#wdd-robot .wdd-robot-body{position:relative;left:0;top:0;transform:none;cursor:pointer;border:0;background:var(--wdd-robot-shell);box-shadow:inset 0 2px 0 var(--wdd-robot-rim),0 8px 10px rgba(0,0,0,.12);border-radius:22px;display:flex;align-items:center;justify-content:center;width:82px;height:64px;box-sizing:content-box;padding:0;margin:0;outline:none;transition:box-shadow .2s;pointer-events:auto}
html:not([data-wbs-robot-style="black"]) #wdd-robot .wdd-robot-body{box-shadow:none;filter:drop-shadow(0 0 1px rgba(0,0,0,.08)) drop-shadow(0 0 7px rgba(0,0,0,.16))}
#wdd-robot.is-dragging .wdd-robot-body{cursor:grabbing}
#wdd-robot .wdd-robot-antenna{position:absolute;left:50%;top:-14px;width:6px;height:16px;transform:translateX(-50%);border-radius:6px;background:var(--wdd-robot-shell);pointer-events:none}
#wdd-robot .wdd-robot-dot{position:absolute;left:50%;top:-18px;width:10px;height:10px;transform:translateX(-50%);border-radius:50%;background:var(--wdd-robot-shell);pointer-events:none;z-index:4}
#wdd-robot .wdd-robot-speak{position:relative;z-index:2;font-size:13px}
#wdd-robot .wdd-robot-wrap{display:flex;align-items:center;justify-content:center;gap:14px;height:18px}
#wdd-robot .wdd-robot-eye{display:block;width:12px;height:18px;border-radius:6px;background:var(--wdd-robot-eye);scale:1;animation:wdd-robot-blink 7s infinite;transition:scale .18s ease}
#wdd-robot:hover .wdd-robot-eye{scale:1.18}
@keyframes wdd-robot-blink{0%,43%,47%,100%{transform:scaleY(1)}45%{transform:scaleY(.15)}}
@media (prefers-reduced-motion: reduce){#wdd-robot .wdd-robot-eye{animation:none}}
/* 自动贴边收起：只留一条贴着宿主边缘的窄条 鼠标靠近再展开（收起时机器人小窗缩成窄条宽度） */
#wdd-robot .wdd-robot-tab{display:none;position:absolute;top:12px;left:0;width:5px;height:33px;border-radius:3px;background:var(--wdd-robot-shell);box-shadow:0 1px 3px rgba(0,0,0,.18);pointer-events:none}
html[data-wbs-robot-style="black"] #wdd-robot .wdd-robot-tab{box-shadow:0 1px 3px rgba(0,0,0,.4)}
html[data-wdd-docked="1"] #wdd-robot .wdd-robot-click{opacity:0;pointer-events:none;transition:opacity .16s ease,transform .22s cubic-bezier(.22,1,.36,1)}
html[data-wdd-docked="1"] #wdd-robot .wdd-robot-tab{display:block}
html[data-wdd-docked="1"][data-wdd-dock-side="left"] #wdd-robot .wdd-robot-tab{display:block;left:0;right:auto}
html[data-wdd-docked="1"][data-wdd-dock-side="right"] #wdd-robot .wdd-robot-tab{display:block;right:0;left:auto}`;

function robotMarkup(appName) {
  return `<div id="wdd-robot" role="button" aria-label="${escapeHtml(appName)} 点击打开面板 可拖动"><span class="wdd-robot-tab" aria-hidden="true"></span><div class="wdd-robot-pet"><div class="wdd-robot-click"><div class="wdd-robot-body"><span class="wdd-robot-antenna" aria-hidden="true"></span><span class="wdd-robot-dot" aria-hidden="true"></span><div class="wdd-robot-speak" aria-hidden="true"><div class="wdd-robot-wrap"><span class="wdd-robot-eye"></span><span class="wdd-robot-eye"></span></div></div></div></div></div></div>`;
}

// 悬浮机器人小窗页面：只画机器人本身 样式与贴边状态由启动器通过 wddRobotState 轮询同步。
function renderStandaloneRobot(options = {}) {
  const appName = String(options.appName || 'WorkBabby');
  const profileName = String(options.profileName || '');
  return `<!doctype html>
<html lang="zh" data-wbs-robot-style="white">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(appName)}</title>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent !important;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
${ROBOT_CSS}
</style>
</head>
<body data-wdd-standalone="1" data-wdd-robot-page="1" data-wdd-profile="${escapeHtml(profileName)}">
${robotMarkup(appName)}
<script>
(function () {
  var lastKey = '';
  function apply(state) {
    if (!state) return;
    var style = state.style === 'black' ? 'black' : 'white';
    var docked = !!state.docked;
    var side = state.side === 'left' ? 'left' : 'right';
    var key = style + '|' + (docked ? '1' : '0') + '|' + side;
    if (key === lastKey) return;
    lastKey = key;
    var html = document.documentElement;
    html.setAttribute('data-wbs-robot-style', style);
    if (docked) {
      html.setAttribute('data-wdd-docked', '1');
      html.setAttribute('data-wdd-dock-side', side);
    } else {
      html.removeAttribute('data-wdd-docked');
      html.removeAttribute('data-wdd-dock-side');
    }
  }
  window.__wddApplyRobotState = apply;
  // 鼠标按下交给启动器启动系统拖动循环：按住拖动小窗 松手没挪动算单击。
  window.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    if (typeof window.wddRobotPointerDown !== 'function') return;
    try {
      var result = window.wddRobotPointerDown();
      if (result && typeof result.catch === 'function') result.catch(function () {});
    } catch (_) {}
  }, true);
  function poll() {
    // 机器人小窗不可见时不再轮询启动器 显隐由启动器推送 __wddApplyRobotState 即时更新。
    if (document.visibilityState === 'hidden') return;
    if (typeof window.wddRobotState !== 'function') return;
    try {
      var result = window.wddRobotState();
      if (result && typeof result.then === 'function') result.then(apply).catch(function () {});
    } catch (_) {}
  }
  poll();
  setInterval(poll, 400);
})();
</script>
</body>
</html>`;
}

// 面板窗口页面：整窗面板 + 自绘标题栏（最小化收起为悬浮机器人 关闭退出）。
// 窗口移动与四边四角缩放由启动器按系统非客户区命中处理 页面不再用固定大窗和窗口区域模拟几何。
function renderStandaloneApp(options = {}) {
  const script = inlineScriptSafe(options.script);
  const appName = String(options.appName || 'WorkBabby');
  const version = String(options.version || '');
  const buildId = String(options.buildId || '');
  const profileName = String(options.profileName || '');
  // 原生标题栏显示应用名与版本号 与窗口顶部标题保持一致
  const title = version ? `${appName} v${version}` : appName;
  const theme = options.theme && typeof options.theme === 'object'
    ? options.theme
    : { id: 'default', resolved: 'default', dark: false, colors: {} };
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/x-icon" href="/panel/icon.ico">
<style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:var(--wb-bg-primary,#f2f3f5);color:var(--wb-color-text-primary,#1f1f1f);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
html{--wdd-frame-inset:0px;--wdd-surface-radius:0px}
html[data-wbs-theme-id] body{transition:background-color .2s ease}
/* 原生窗口保留系统可缩放矩形：html 透明，可见表面内缩 --wdd-frame-inset 绘制圆角、细边与柔影，
   四周透明边距给抗锯齿与投影留空间；该值与 window.go 的 standalonePanelFrameInset 同源。
   body 铺满整个窗口只作 fixed 浮层的坐标基准（contain 让它成为包含块），圆角表面由表面层与面板根节点裁剪；
   所有悬浮窗按视口坐标定位与夹紧，窗口拉伸后仍落在窗口内，不会被透明边距和圆角裁掉。 */
html.wdd-native-titlebar{--wdd-frame-inset:12px;--wdd-surface-radius:16px;background:transparent !important}
html.wdd-native-titlebar body[data-wdd-standalone="1"]:not([data-wdd-robot-page="1"]){position:fixed !important;left:0 !important;top:0 !important;right:0 !important;bottom:0 !important;width:auto !important;height:auto !important;background:transparent !important;contain:layout paint;overflow:hidden}
/* 可见表面底与投影：单独一层，避免 fixed 浮层的包含块被内缩 */
#wdd-surface-frame{display:none;position:fixed;left:var(--wdd-frame-inset,0px);top:var(--wdd-frame-inset,0px);right:var(--wdd-frame-inset,0px);bottom:var(--wdd-frame-inset,0px);z-index:0;border-radius:var(--wdd-surface-radius,0px);background:var(--wb-bg-primary,#f2f3f5);pointer-events:none}
html.wdd-native-titlebar #wdd-surface-frame{display:block;box-shadow:0 0 0 1px var(--wb-border-subtle,rgba(0,0,0,.08)),0 4px 12px rgba(0,0,0,.24)}
html[data-theme="dark"].wdd-native-titlebar #wdd-surface-frame{box-shadow:0 0 0 1px rgba(255,255,255,.08),0 6px 16px rgba(0,0,0,.52)}
html[data-wbs-theme-id="nebula"].wdd-native-titlebar #wdd-surface-frame{box-shadow:0 0 0 1px rgba(255,255,255,.1),0 6px 18px rgba(0,0,0,.55);background:#0a0a0a}
/* 独立应用是整窗面板：面板铺满圆角表面 内部样式 页签 功能仍与客户端内同一套；
   z-index 压到标题栏与缩放热区之下 避免面板内容盖住四边缩放热区 */
html body[data-wdd-standalone="1"] .wbs-root{position:fixed !important;left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;width:auto !important;height:auto !important;z-index:10 !important;border-radius:var(--wdd-surface-radius,0px);overflow:hidden}
/* 自绘标题栏占顶部 36px 面板内容从标题栏下方开始铺满圆角表面 窗口尺寸变化时随之伸缩 */
html.wdd-native-titlebar body[data-wdd-standalone="1"] .wbs-root{top:calc(var(--wdd-frame-inset,0px) + 36px) !important;border-radius:0 0 var(--wdd-surface-radius,0px) var(--wdd-surface-radius,0px)}
html body[data-wdd-standalone="1"] .wbs-root .wbs-panel{left:0 !important;right:0 !important;top:0 !important;bottom:0 !important;width:100% !important;height:100% !important;max-width:none !important;max-height:none !important;box-sizing:border-box !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;background:var(--wb-bg-primary,#ffffff) !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;color:var(--wb-color-text-primary,#1f1f1f) !important}
/* 独立应用背景层：壁纸图片铺满圆角表面 蒙版与模糊强度按主题设置生效 */
#wdd-bg-clip{position:fixed;left:var(--wdd-frame-inset,0px);top:var(--wdd-frame-inset,0px);right:var(--wdd-frame-inset,0px);bottom:var(--wdd-frame-inset,0px);z-index:0;border-radius:var(--wdd-surface-radius,0px);overflow:hidden;pointer-events:none}
#wdd-bg-layer{position:absolute;inset:0;z-index:0;pointer-events:none;background-position:center;background-size:cover;background-repeat:no-repeat;opacity:0;transition:opacity .25s ease;transform:scale(1.04)}
#wdd-bg-layer.show{opacity:1}
#wdd-mask-layer{position:fixed;left:var(--wdd-frame-inset,0px);top:var(--wdd-frame-inset,0px);right:var(--wdd-frame-inset,0px);bottom:var(--wdd-frame-inset,0px);z-index:1;border-radius:var(--wdd-surface-radius,0px);pointer-events:none;background:#000;opacity:0;transition:opacity .25s ease}
/* 毛玻璃主题：背景层可模糊 面板半透明并模糊背景 低负载模式关闭毛玻璃 */
html[data-wbs-theme-id="nebula"] body{background-color:#0a0a0a !important}
html[data-wbs-theme-id="nebula"] #wdd-bg-layer{filter:blur(var(--wdd-bg-blur,0px))}
html[data-wbs-theme-id="nebula"] body[data-wdd-standalone="1"] .wbs-root .wbs-panel{background:rgba(10,10,12,var(--wdd-panel-alpha,.16)) !important;backdrop-filter:blur(var(--wdd-panel-blur,0px)) saturate(1.25) !important;-webkit-backdrop-filter:blur(var(--wdd-panel-blur,0px)) saturate(1.25) !important}
html[data-wbs-lite="1"] #wdd-bg-layer,html[data-wbs-lite="1"] #wdd-mask-layer{display:none !important}
html[data-wbs-lite="1"][data-wbs-theme-id="nebula"] body[data-wdd-standalone="1"] .wbs-root .wbs-panel{background:var(--wb-bg-primary,#0a0a0a) !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important}
/* 独立应用本身就是整窗面板：不显示悬浮机器人入口 面板也不会收起成机器人图标 */
html body[data-wdd-standalone="1"] .wbs-root .wbs-fab{display:none !important}
/* 自绘标题栏已经显示应用名 去掉面板自带的品牌头 避免两层顶部栏叠在一起 */
html body[data-wdd-standalone="1"] .wbs-root .wbs-panel .wbs-head{display:none !important}
html body[data-wdd-standalone="1"] .wbs-root .wbs-panel-resize{display:none !important}
/* 独立应用：用量统计与会话连接图作为整页出现 铺满标题栏下方的整个页面 不再是居中的圆角弹窗卡片。
   整页层同样按透明边距内缩并裁成圆角 不盖住窗口四周的透明边距。 */
html body[data-wdd-standalone="1"] #wbs-token-stats-modal{left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;padding:0 !important;border-radius:var(--wdd-surface-radius,0px) !important;overflow:hidden;background:var(--wb-bg-primary,#f2f3f5) !important}
html body[data-wdd-standalone="1"] #wbs-token-stats-modal>.wbs-token-stats-modal{width:100% !important;max-width:none !important;height:100% !important;max-height:none !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;background:var(--wb-bg-primary,#ffffff) !important}
html body[data-wdd-standalone="1"] #wbs-token-stats-modal .wbs-usage-header,
html body[data-wdd-standalone="1"] #wbs-token-stats-modal>.wbs-token-stats-modal>.wbs-modal-actions{background:var(--wb-bg-primary,#ffffff) !important}
html body[data-wdd-standalone="1"] #wbs-conn-graph.wbs-conn-mask{left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;padding:0 !important;border-radius:var(--wdd-surface-radius,0px) !important;overflow:hidden;background:var(--wb-bg-primary,#f2f3f5) !important;z-index:50 !important}
html body[data-wdd-standalone="1"] #wbs-conn-graph .wbs-conn-modal{width:100% !important;max-width:none !important;height:100% !important;max-height:none !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;background:var(--wb-bg-primary,#ffffff) !important}
html body[data-wdd-standalone="1"] #wbs-auto-discovery-mask{left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;padding:0 !important;border-radius:var(--wdd-surface-radius,0px) !important;overflow:hidden;background:var(--wb-bg-primary,#f2f3f5) !important;z-index:50 !important}
html body[data-wdd-standalone="1"] #wbs-auto-discovery-mask>.wbs-auto-discovery-modal{width:100% !important;max-width:none !important;height:100% !important;max-height:none !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;background:var(--wb-bg-primary,#ffffff) !important}
html body[data-wdd-standalone="1"] #wbs-auto-discovery-mask .wbs-auto-discovery-header{background:var(--wb-bg-primary,#ffffff) !important}
html body[data-wdd-standalone="1"] #wbs-account-order-mask{left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;padding:0 !important;border-radius:var(--wdd-surface-radius,0px) !important;overflow:hidden;background:var(--wb-bg-primary,#f2f3f5) !important;z-index:50 !important}
html body[data-wdd-standalone="1"] #wbs-account-order-mask>.wbs-account-order-modal{width:100% !important;max-width:none !important;height:100% !important;max-height:none !important;padding:0 !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;background:var(--wb-bg-primary,#ffffff) !important}
html body[data-wdd-standalone="1"] #wbs-account-order-mask .wbs-account-order-head{margin:0 !important;padding:12px 20px !important;border-bottom:1px solid var(--wb-border-subtle,rgba(0,0,0,.08)) !important;background:var(--wb-bg-primary,#ffffff) !important;width:100% !important;max-width:none !important;box-sizing:border-box !important}
html body[data-wdd-standalone="1"] #wbs-account-order-mask .wbs-account-order-body{box-sizing:border-box;width:100%;max-width:none !important;margin:0 !important;padding:0 !important;flex:1 1 auto;min-height:0}
html body[data-wdd-standalone="1"] #wbs-account-order-mask>.wbs-account-order-modal>.wbs-password-error{width:100%;max-width:none;margin:0;padding:0 24px 14px;box-sizing:border-box}
html.wdd-native-titlebar body[data-wdd-standalone="1"] #wbs-token-stats-modal,
html.wdd-native-titlebar body[data-wdd-standalone="1"] #wbs-conn-graph.wbs-conn-mask,
html.wdd-native-titlebar body[data-wdd-standalone="1"] #wbs-auto-discovery-mask,
html.wdd-native-titlebar body[data-wdd-standalone="1"] #wbs-auto-discovery-guide,
html.wdd-native-titlebar body[data-wdd-standalone="1"] #wbs-account-order-mask{top:calc(var(--wdd-frame-inset,0px) + 36px) !important;border-radius:0 0 var(--wdd-surface-radius,0px) var(--wdd-surface-radius,0px) !important}
/* 弹窗遮罩与全屏膜层在原生窗口里同样只覆盖圆角表面 不铺到透明边距上 */
html.wdd-native-titlebar body[data-wdd-standalone="1"] .wbs-modal-mask:not(.wbs-modal-mask-panel){left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;border-radius:var(--wdd-surface-radius,0px) !important}
html.wdd-native-titlebar body[data-wdd-standalone="1"] #wbs-token-stats-modal .wbs-usage-modal-mask{left:var(--wdd-frame-inset,0px) !important;right:var(--wdd-frame-inset,0px) !important;top:var(--wdd-frame-inset,0px) !important;bottom:var(--wdd-frame-inset,0px) !important;border-radius:var(--wdd-surface-radius,0px) !important}
/* 自绘标题栏：面板顶部显示应用名 最小化 关闭按钮 窗口拖动与边缘缩放由启动器按系统命中处理 */
#wdd-titlebar{display:none;position:fixed;left:var(--wdd-frame-inset,0px);right:var(--wdd-frame-inset,0px);top:var(--wdd-frame-inset,0px);height:36px;z-index:40;box-sizing:border-box;align-items:center;background:var(--wb-bg-primary,#ffffff);color:var(--wb-color-text-primary,#1f1f1f);border-bottom:1px solid rgba(0,0,0,.07);border-radius:var(--wdd-surface-radius,0px) var(--wdd-surface-radius,0px) 0 0;user-select:none;-webkit-user-select:none;font-family:inherit}
html.wdd-native-titlebar #wdd-titlebar{display:flex}
#wdd-resize-edges{display:none;position:fixed;left:var(--wdd-frame-inset,0px);right:var(--wdd-frame-inset,0px);top:var(--wdd-frame-inset,0px);bottom:var(--wdd-frame-inset,0px);z-index:2147483647;pointer-events:none}
html.wdd-native-titlebar #wdd-resize-edges{display:block}
#wdd-resize-edges i{position:absolute;display:block;pointer-events:auto;touch-action:none}
#wdd-resize-edges [data-wdd-edge=left]{left:0;top:0;bottom:0;width:6px;cursor:ew-resize}
#wdd-resize-edges [data-wdd-edge=right]{right:0;top:0;bottom:0;width:6px;cursor:ew-resize}
#wdd-resize-edges [data-wdd-edge=top]{left:0;right:92px;top:0;height:6px;cursor:ns-resize}
#wdd-resize-edges [data-wdd-edge=bottom]{left:0;right:0;bottom:0;height:6px;cursor:ns-resize}
#wdd-resize-edges [data-wdd-edge=top-left]{left:0;top:0;width:10px;height:10px;cursor:nwse-resize}
#wdd-resize-edges [data-wdd-edge=bottom-left]{left:0;bottom:0;width:10px;height:10px;cursor:nesw-resize}
#wdd-resize-edges [data-wdd-edge=top-right]{right:0;top:0;width:10px;height:10px;cursor:nesw-resize}
#wdd-resize-edges [data-wdd-edge=bottom-right]{right:0;bottom:0;width:10px;height:10px;cursor:nwse-resize}
html[data-theme="dark"] #wdd-titlebar{border-bottom-color:rgba(255,255,255,.08)}
#wdd-titlebar .wdd-tb-title{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;height:100%;padding:0 0 0 12px;overflow:hidden;white-space:nowrap;font-size:12px;font-weight:600;letter-spacing:.01em}
#wdd-titlebar .wdd-tb-title img{width:16px;height:16px;flex:0 0 auto;display:block}
#wdd-titlebar .wdd-tb-title span{overflow:hidden;text-overflow:ellipsis}
#wdd-titlebar .wdd-tb-buttons{display:flex;flex:0 0 auto;height:100%}
#wdd-titlebar .wdd-tb-btn{width:46px;height:100%;display:inline-flex;align-items:center;justify-content:center;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:inherit;cursor:default;outline:none;font:inherit;transition:background-color .12s ease}
#wdd-titlebar .wdd-tb-btn:hover{background:rgba(0,0,0,.07)}
#wdd-titlebar .wdd-tb-btn:active{background:rgba(0,0,0,.13)}
html[data-theme="dark"] #wdd-titlebar .wdd-tb-btn:hover{background:rgba(255,255,255,.09)}
html[data-theme="dark"] #wdd-titlebar .wdd-tb-btn:active{background:rgba(255,255,255,.15)}
#wdd-titlebar .wdd-tb-btn.wdd-tb-close:hover{background:#e81123;color:#fff}
#wdd-titlebar .wdd-tb-btn.wdd-tb-close:active{background:#f1707a;color:#fff}
#wdd-titlebar .wdd-tb-btn svg{width:12px;height:12px;display:block;pointer-events:none}
html[data-wbs-theme-id="nebula"] #wdd-titlebar{background:transparent;color:#fff;border-bottom-color:rgba(255,255,255,.08)}
html[data-wbs-theme-id="nebula"] #wdd-titlebar .wdd-tb-btn:hover{background:rgba(255,255,255,.12)}
html[data-wbs-theme-id="nebula"] #wdd-titlebar .wdd-tb-btn:active{background:rgba(255,255,255,.2)}
html[data-wbs-theme-id="nebula"] #wdd-titlebar .wdd-tb-btn.wdd-tb-close:hover{background:#e81123;color:#fff}
html[data-wbs-lite="1"][data-wbs-theme-id="nebula"] #wdd-titlebar{background:#0a0a0a}
#wdd-boot-log{position:fixed;left:calc(var(--wdd-frame-inset,0px) + 8px);top:calc(var(--wdd-frame-inset,0px) + 44px);z-index:2147483647;max-width:70vw;max-height:40vh;overflow:auto;margin:0;padding:6px 8px;border-radius:8px;background:rgba(170,30,30,.94);color:#fff;font:12px/1.5 Consolas,monospace;white-space:pre-wrap;cursor:pointer;display:none}
/* 独立应用窗口可拉伸：弹窗与账号选择浮层的高度按窗口收缩 内容超出时在自身内部滚动 不顶出窗口 */
html body[data-wdd-standalone="1"] .wbs-modal:not(.wbs-auto-editor-modal):not(.wbs-auto-agent-modal):not(.wbs-sess-export-dialog){max-height:calc(100vh - 32px);overflow-y:auto}
html body[data-wdd-standalone="1"] .wbs-sess-pop{max-height:calc(100vh - 16px);overflow-y:auto}
html body[data-wdd-standalone="1"] .wbs-sess-pop .wbs-sess-pop-list{max-height:min(302px,calc(100vh - 140px))}
</style>
<script>
(function () {
  // 由启动器内嵌窗口提供 wddWindowAction 时才显示自绘标题栏 回退浏览器窗口仍用系统标题栏
  if (typeof window.wddWindowAction === 'function') document.documentElement.classList.add('wdd-native-titlebar');
  // 独立页面没有宿主客户端提供 --wb-* 令牌 这里按已保存主题（深色 浅色 跟随系统 自定义主题）直接应用到页面自身
  var WDD_THEME = ${safeJsonForScript(theme)};
  var WDD_PANEL_VERSION = ${safeJsonForScript(version)};
  var WDD_PANEL_BUILD_ID = ${safeJsonForScript(buildId)};
  var wddVersionReloading = false;
  var DARK_TOKENS = ${safeJsonForScript(DARK_TOKENS)};
  var LIGHT_TOKENS = ${safeJsonForScript(LIGHT_TOKENS)};
  var lastThemeKey = '';
  var lastBackgroundKey = '';
  function resolveTheme(payload) {
    var id = String((payload && payload.id) || 'default');
    var dark = !!(payload && payload.dark);
    var resolved = String((payload && payload.resolved) || id);
    var colors = (payload && payload.colors && typeof payload.colors === 'object') ? payload.colors : {};
    if (id === 'system') {
      dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      resolved = dark ? 'dark' : 'default';
    }
    var styleSystem = /^([a-z0-9-]+)-system$/.exec(id);
    if (styleSystem) {
      dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      resolved = styleSystem[1] + (dark ? '-dark' : '-light');
      colors = (dark ? payload.colorsDark : payload.colorsLight) || {};
    }
    return {
      id: id, resolved: resolved, dark: dark,
      colors: colors,
      background: String((payload && payload.background) || ''),
      mask: (payload && typeof payload.mask === 'number' && isFinite(payload.mask)) ? payload.mask : 0.3,
      blur: (payload && typeof payload.blur === 'number' && isFinite(payload.blur)) ? payload.blur : 0,
    };
  }
  function themeKeyOf(t) {
    return t.resolved + '|' + (t.dark ? '1' : '0') + '|' + JSON.stringify(t.colors) + '|' + t.background + '|' + t.mask + '|' + t.blur;
  }
  function applyWddBackground(t) {
    if (!document.body) return;
    var bgLayer = document.getElementById('wdd-bg-layer');
    var maskLayer = document.getElementById('wdd-mask-layer');
    // 背景图 蒙版 模糊都没变时不再重复写 style 与 CSS 变量，避免每次补拍都触发整页样式重算。
    var bgKey = String(t.background || '') + '|' + t.mask + '|' + t.blur;
    if (bgKey === lastBackgroundKey && bgLayer && maskLayer) return;
    if (!bgLayer) {
      bgLayer = document.createElement('div');
      bgLayer.id = 'wdd-bg-layer';
      bgLayer.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(bgLayer, document.body.firstChild);
    }
    if (!maskLayer) {
      maskLayer = document.createElement('div');
      maskLayer.id = 'wdd-mask-layer';
      maskLayer.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(maskLayer, bgLayer.nextSibling);
    }
    var hasBg = !!t.background;
    bgLayer.style.backgroundImage = t.background ? 'url("' + t.background + '")' : 'none';
    bgLayer.classList.toggle('show', hasBg);
    var mask = Math.max(0, Math.min(1, Number(t.mask) || 0));
    maskLayer.style.opacity = hasBg ? String(mask) : '0';
    var blurPx = Math.round((t.blur || 0) * 32 * 10) / 10;
    document.documentElement.style.setProperty('--wdd-bg-blur', blurPx + 'px');
    // 面板本身的底色与背景模糊跟随蒙版和毛玻璃滑块：两者最低时面板几乎透明且背景不模糊 壁纸清晰可见
    var panelAlpha = Math.round((0.06 + mask * 0.34) * 100) / 100;
    document.documentElement.style.setProperty('--wdd-panel-alpha', String(panelAlpha));
    document.documentElement.style.setProperty('--wdd-panel-blur', Math.round(blurPx * 0.6 * 10) / 10 + 'px');
    bgLayer.style.transform = 'scale(' + (1 + Math.min(0.3, blurPx / 200)) + ')';
    lastBackgroundKey = bgKey;
  }
  function applyWddTheme(payload) {
    var t = resolveTheme(payload);
    var html = document.documentElement;
    html.setAttribute('data-wbs-theme-id', t.resolved);
    html.setAttribute('data-theme', t.dark ? 'dark' : 'light');
    if (t.dark) html.classList.add('cb-dark'); else html.classList.remove('cb-dark');
    html.style.colorScheme = t.dark ? 'dark' : 'light';
    applyWddBackground(t);
    var css = t.dark ? DARK_TOKENS : LIGHT_TOKENS;
    for (var k in t.colors) {
      if (Object.prototype.hasOwnProperty.call(t.colors, k)) css += k + ':' + t.colors[k] + ';';
    }
    var style = document.getElementById('wdd-theme-tokens');
    if (!style) {
      style = document.createElement('style');
      style.id = 'wdd-theme-tokens';
      document.head.appendChild(style);
    }
    style.textContent = ':root{' + css + '}';
    lastThemeKey = themeKeyOf(t);
    window.__wddTheme = t;
  }
  window.__wddApplyTheme = applyWddTheme;
  applyWddTheme(WDD_THEME);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { applyWddTheme(window.__wddTheme || WDD_THEME); });
  }

  // 面板在独立页面里请求本地接口时带上标记 守护进程据此免调试端口直接应用主题并回报已生效
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  function pollTheme() {
    // 窗口隐藏或最小化时不请求主题接口 恢复可见后下一拍立即补取。
    if (document.visibilityState === 'hidden') return;
    var req = origFetch ? origFetch('/panel/theme', { cache: 'no-store' }) : fetch('/panel/theme', { cache: 'no-store' });
    req.then(function (r) { return r.json(); }).then(function (p) {
      if (!p || !p.ok) return;
      // 更新后守护进程换了新版本（同版本重建靠 buildId 区分）而当前页面还是旧版脚本：
      // 刷新页面加载新版面板与标题版本
      var buildChanged = !!(p.buildId && WDD_PANEL_BUILD_ID && String(p.buildId) !== String(WDD_PANEL_BUILD_ID));
      var versionChanged = !!(p.version && WDD_PANEL_VERSION && String(p.version).replace(/^v/i, '') !== String(WDD_PANEL_VERSION).replace(/^v/i, ''));
      if (buildChanged || versionChanged) {
        if (wddVersionReloading) return;
        wddVersionReloading = true;
        try { location.reload(); } catch (_) {}
        return;
      }
      var t = resolveTheme(p);
      var key = themeKeyOf(t);
      if (key === lastThemeKey) return;
      applyWddTheme(p);
    }).catch(function () {});
  }
  // 窗口从隐藏恢复可见时立即补一拍，不必等下一个 600ms 间隔。
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'hidden') pollTheme();
  });
  // 主题轮询缩短到 600ms：切主题 / 换壁纸后整窗即时换肤（本页主动保存时还会立即应用一次）。
  setInterval(pollTheme, 600);
})();
</script>
</head>
<body data-wdd-standalone="1" data-wdd-profile="${escapeHtml(profileName)}">
<div id="wdd-surface-frame" aria-hidden="true"></div>
<div id="wdd-bg-clip" aria-hidden="true"><div id="wdd-bg-layer"></div></div>
<div id="wdd-mask-layer" aria-hidden="true"></div>
<div id="wdd-titlebar" role="presentation">
  <div class="wdd-tb-title"><img id="wdd-tb-icon" src="/panel/icon.ico" alt=""><span>${escapeHtml(title)}</span></div>
  <div class="wdd-tb-buttons">
    <button class="wdd-tb-btn wdd-tb-min" id="wdd-tb-min" type="button" title="最小化" aria-label="最小化"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M3.5 8.5h9"/></svg></button>
    <button class="wdd-tb-btn wdd-tb-close" id="wdd-tb-close" type="button" title="关闭" aria-label="关闭"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
  </div>
</div>
<div id="wdd-resize-edges" aria-hidden="true">
  <i data-wdd-edge="top"></i><i data-wdd-edge="left"></i><i data-wdd-edge="right"></i><i data-wdd-edge="bottom"></i>
  <i data-wdd-edge="top-left"></i><i data-wdd-edge="top-right"></i><i data-wdd-edge="bottom-left"></i><i data-wdd-edge="bottom-right"></i>
</div>
<pre id="wdd-boot-log" title="关闭"></pre>
<script>
(function () {
  // 标题栏图标加载失败时隐藏图片位 避免浏览器破图占位留在标题栏；
  // 自定义图标生成或恢复后面板会调用 __wddRefreshIcon 重新请求最新图标
  var tbIcon = document.getElementById('wdd-tb-icon');
  if (tbIcon) tbIcon.addEventListener('error', function () { tbIcon.style.display = 'none'; });
  window.__wddRefreshIcon = function () {
    var stamp = '?t=' + Date.now();
    var img = document.getElementById('wdd-tb-icon');
    if (img) {
      img.style.display = '';
      img.src = '/panel/icon.ico' + stamp;
    }
    var link = document.querySelector('link[rel="icon"]');
    if (link) link.href = '/panel/icon.ico' + stamp;
  };
  var errors = [];
  var box = document.getElementById('wdd-boot-log');
  if (box) box.addEventListener('click', function () { box.style.display = 'none'; });
  function report(message) {
    var text = String(message || '脚本错误');
    if (errors.indexOf(text) >= 0) return;
    errors.push(text);
    if (!box) return;
    box.style.display = 'block';
    box.textContent = errors.slice(0, 12).join('\\n');
  }
  window.__wddStandaloneErrors = errors;
  window.addEventListener('error', function (event) {
    report((event && (event.message || (event.error && event.error.message))) || '脚本错误');
  });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    report((reason && (reason.message || reason)) || '异步错误');
  });
})();
</script>
<script>${script}</script>
<script>
(function () {
  // 自绘标题栏按钮：最小化即收起为悬浮机器人 关闭退出 通过启动器绑定的 wddWindowAction 调用；
  // 标题栏拖动与四边四角缩放沿用原逻辑：页面识别按下与拖动意图 再交给启动器启动系统原生拖动缩放循环。
  // WebView2 子窗口盖满窗口 鼠标消息到不了启动器窗口 所以入口必须在页面侧。
  var bar = document.getElementById('wdd-titlebar');
  var edges = document.getElementById('wdd-resize-edges');
  var minBtn = document.getElementById('wdd-tb-min');
  var close = document.getElementById('wdd-tb-close');
  var action = (typeof window.wddWindowAction === 'function') ? window.wddWindowAction : null;
  function call(name) {
    if (!action) return null;
    // 启动器绑定可能是单参或变参 只传动作名兼容两种签名 避免 function arguments mismatch 导致关闭失效
    try {
      var result = action(name);
      if (result && typeof result.catch === 'function') result.catch(function () {});
      return result;
    } catch (_) { return null; }
  }
  if (bar) {
    var dragState = null;
    bar.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest('.wdd-tb-btn')) return;
      dragState = { id: ev.pointerId, x: ev.screenX, y: ev.screenY };
      try { bar.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    bar.addEventListener('pointermove', function (ev) {
      if (!dragState || ev.pointerId !== dragState.id) return;
      if (Math.abs(ev.screenX - dragState.x) + Math.abs(ev.screenY - dragState.y) < 3) return;
      dragState = null;
      call('drag');
    });
    var clearTitleDrag = function () { dragState = null; };
    bar.addEventListener('pointerup', clearTitleDrag);
    bar.addEventListener('pointercancel', clearTitleDrag);
    bar.addEventListener('lostpointercapture', clearTitleDrag);
  }
  if (edges) edges.addEventListener('pointerdown', function (e) {
    var zone = e.target && e.target.closest ? e.target.closest('[data-wdd-edge]') : null;
    if (!zone || e.button !== 0) return;
    e.preventDefault();
    call('resize-' + zone.getAttribute('data-wdd-edge'));
  });
  if (minBtn) minBtn.addEventListener('click', function () { call('minimize'); });
  if (close) close.addEventListener('click', function () { call('close'); });
})();
</script>
<script>
(function () {
  function panelShown() {
    var panel = document.querySelector('.wbs-root .wbs-panel');
    return !!(panel && panel.classList.contains('show'));
  }
  function openPanel() {
    if (panelShown()) return true;
    try {
      window.dispatchEvent(new CustomEvent('workbabby:panel-open', { detail: { open: true } }));
    } catch (_) {}
    if (panelShown()) return true;
    var fab = document.querySelector('.wbs-root .wbs-fab .button');
    if (fab) { try { fab.click(); } catch (_) {} }
    return panelShown();
  }
  var attempts = 0;
  function tick() {
    attempts++;
    if (openPanel() || attempts >= 20) return;
    setTimeout(tick, attempts <= 3 ? 30 : 150);
  }
  // 面板脚本与本脚本同页同步执行 解析完立即展开并发出首屏请求 不再等 DOMContentLoaded 与 30ms 定时器；
  // 若脚本异常或宿主延迟可用 仍由 short/150ms 重试与 DOMContentLoaded 兜底，保持最多 20 次尝试。
  tick();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { if (!panelShown()) tick(); });
})();
</script>
</body>
</html>`;
}

// 独立浮窗页面：成长计划 账号备注在原生外挂小窗里由面板同一份脚本按浮窗模式渲染，
// 自己请求本地接口与复用领取逻辑，不依赖面板窗口推送内容或整份样式。
function renderStandaloneTip(options = {}) {
  const appName = String(options.appName || 'WorkBabby');
  const version = String(options.version || '');
  const buildId = String(options.buildId || '');
  const profileName = String(options.profileName || '');
  const kind = String(options.kind || 'growth');
  const uid = String(options.uid || '');
  const lang = String(options.lang || 'zh');
  const script = inlineScriptSafe(options.script);
  const theme = options.theme && typeof options.theme === 'object'
    ? options.theme
    : { id: 'default', resolved: 'default', dark: false, colors: {} };
  const modeJson = safeJsonForScript({ kind, uid, lang });
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(appName)}</title>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent !important;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
#wdd-tip-root{position:fixed;left:0;top:0;right:0;bottom:0;overflow:auto;box-sizing:border-box;display:flex;align-items:flex-start;overscroll-behavior:contain}
#wdd-tip-root>.wbs-status-popover,#wdd-tip-root>.wbs-account-note-popover{position:static !important;left:auto !important;top:auto !important;right:auto !important;bottom:auto !important;z-index:1 !important;flex:1 1 auto;width:100% !important;min-width:0 !important;max-width:none !important;max-height:none !important;height:auto !important;min-height:0 !important;overflow:visible !important;box-sizing:border-box !important;margin:0 !important}
#wdd-tip-root::-webkit-scrollbar{width:6px;height:6px}
#wdd-tip-root::-webkit-scrollbar-thumb{background:rgba(128,128,128,.35);border-radius:3px}
</style>
<script>
(function () {
  // 浮窗与面板同源轮询主题，跟随面板的深浅色与自定义主题色。
  var WDD_THEME = ${safeJsonForScript(theme)};
  var WDD_PANEL_VERSION = ${safeJsonForScript(version)};
  // 浮窗页也必须声明构建号：轮询分支会读它比较 buildId，缺声明会抛 ReferenceError 被 catch 吞掉，主题就永远停在首次加载。
  var WDD_PANEL_BUILD_ID = ${safeJsonForScript(buildId)};
  var DARK_TOKENS = ${safeJsonForScript(DARK_TOKENS)};
  var LIGHT_TOKENS = ${safeJsonForScript(LIGHT_TOKENS)};
  var lastKey = '';
  function resolve(payload) {
    var id = String((payload && payload.id) || 'default');
    var dark = !!(payload && payload.dark);
    var resolved = String((payload && payload.resolved) || id);
    var colors = (payload && payload.colors && typeof payload.colors === 'object') ? payload.colors : {};
    if (id === 'system') {
      dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      resolved = dark ? 'dark' : 'default';
    }
    var systemStyle = /^([a-z0-9-]+)-system$/.exec(id);
    if (systemStyle) {
      dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      resolved = systemStyle[1] + (dark ? '-dark' : '-light');
      colors = (dark ? payload.colorsDark : payload.colorsLight) || {};
    }
    return { id: id, resolved: resolved, dark: dark, colors: colors };
  }
  function keyOf(t) { return t.resolved + '|' + (t.dark ? '1' : '0') + '|' + JSON.stringify(t.colors); }
  function apply(payload) {
    var t = resolve(payload);
    var html = document.documentElement;
    html.setAttribute('data-wbs-theme-id', t.resolved);
    html.setAttribute('data-theme', t.dark ? 'dark' : 'light');
    if (t.dark) html.classList.add('cb-dark'); else html.classList.remove('cb-dark');
    html.style.colorScheme = t.dark ? 'dark' : 'light';
    var css = t.dark ? DARK_TOKENS : LIGHT_TOKENS;
    for (var k in t.colors) {
      if (Object.prototype.hasOwnProperty.call(t.colors, k)) css += k + ':' + t.colors[k] + ';';
    }
    var style = document.getElementById('wdd-theme-tokens');
    if (!style) { style = document.createElement('style'); style.id = 'wdd-theme-tokens'; document.head.appendChild(style); }
    style.textContent = ':root{' + css + '}';
    lastKey = keyOf(t);
  }
  apply(WDD_THEME);
  setInterval(function () {
    if (document.visibilityState === 'hidden') return;
    fetch('/panel/theme', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (p) {
      if (!p || !p.ok) return;
      var buildChanged = !!(p.buildId && WDD_PANEL_BUILD_ID && String(p.buildId) !== String(WDD_PANEL_BUILD_ID));
      var versionChanged = !!(p.version && WDD_PANEL_VERSION && String(p.version).replace(/^v/i, '') !== String(WDD_PANEL_VERSION).replace(/^v/i, ''));
      if (buildChanged || versionChanged) {
        try { location.reload(); } catch (_) {}
        return;
      }
      var t = resolve(p);
      if (keyOf(t) === lastKey) return;
      apply(p);
    }).catch(function () {});
  }, 450);
})();
</script>
</head>
<body data-wdd-standalone="1" data-wdd-tip-page="1" data-wdd-profile="${escapeHtml(profileName)}">
<div id="wdd-tip-root"></div>
<script>
// 原生壳按槽位把固定状态直接送到本页：不经过 localStorage，多个外挂浮窗各自独立。
window.__wddTipSetPinned = function (on) {
  var root = document.getElementById('wdd-tip-root');
  var child = root && root.firstElementChild;
  if (child && child.classList) child.classList.toggle('is-pinned', !!on);
};
</script>
<script>window.__WDD_TIP_MODE__ = ${modeJson};</script>
<script>${script}</script>
<script>
(function () {
  // 原生绑定偶尔晚于首次导航注册：检测不到就短暂重载一次拿到绑定，避免关闭与尺寸上报失效。
  if (typeof window.wddTipEvent === 'function' && typeof window.wddTipSize === 'function') {
    try { sessionStorage.removeItem('wddTipBoot'); } catch (_) {}
    return;
  }
  var tries = 0;
  try { tries = Number(sessionStorage.getItem('wddTipBoot') || '0') || 0; } catch (_) {}
  if (tries >= 20) return;
  try { sessionStorage.setItem('wddTipBoot', String(tries + 1)); } catch (_) {}
  setTimeout(function () { location.reload(); }, 500);
})();
</script>
</body>
</html>`;
}

module.exports = {
  renderStandaloneApp, renderStandaloneRobot, renderStandaloneTip, inlineScriptSafe, safeJsonForScript,
  DARK_TOKENS, LIGHT_TOKENS, HOST_DARK_COLORS, HOST_LIGHT_COLORS,
};
