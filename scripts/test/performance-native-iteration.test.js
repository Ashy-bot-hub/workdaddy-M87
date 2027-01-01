'use strict';

// 原生壳性能迭代守卫：Windows 前台事件合并、宿主探测节流、浮窗槽位缓存、
// 原生壳 Tick 内宿主查询复用与 macOS/Linux 平台层降载不得回退。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const goWindow = read('windows-native/window.go');
const shellGo = read('native-shell/shell.go');
const darwin = read('native-shell/platform_darwin.m');
const linux = read('native-shell/platform_linux.c');

function block(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `缺少标记 ${startMarker}`);
  const end = endMarker ? source.indexOf(endMarker, start + startMarker.length) : -1;
  return source.slice(start, end > start ? end : source.length);
}

test('Windows 前台事件钩子合并重复通知且保持即时刷新', () => {
  const hook = block(goWindow, 'func standaloneForegroundHookProc(', '// standaloneEvalOn');
  assert.ok(hook.includes('atomic.CompareAndSwapInt32(&standalonePresencePostPending, 0, 1)'), '连续前台事件只保留一条待处理消息');
  assert.ok(hook.includes('procPostMessageW.Call(standaloneRobotHwnd, wmStandalonePresence, 0, 0)'), '前台变化仍立即投递刷新消息');
  const wndproc = block(goWindow, 'func standaloneWndProc(', 'func installStandaloneWindowHook(');
  assert.ok(wndproc.includes('case wmStandalonePresence:') && wndproc.includes('atomic.StoreInt32(&standalonePresencePostPending, 0)') && wndproc.includes('standaloneRefreshPresence()'), '处理消息前清除合并标记并立即刷新');
  const hookBlock = block(goWindow, 'func standaloneForegroundHookProc(', '// standaloneEvalOn');
  assert.ok(!hookBlock.includes('AfterFunc') && !hookBlock.includes('SetTimer'), '合并只丢弃重复通知 不用定时器延时隐藏');
});

test('Windows 宿主退出探测节流放宽到 1 秒', () => {
  assert.ok(/standaloneHostProbeInterval\s*=\s*1000 \* time\.Millisecond/.test(goWindow), '进程快照探测间隔提升到 1000ms');
  assert.ok(/standaloneHostExitGrace\s*=\s*5 \* time\.Second/.test(goWindow), '保留 5 秒退出宽限期');
});

test('Windows 外挂浮窗槽位遍历缓存复用', () => {
  const slots = block(goWindow, 'func standaloneTipSlots()', 'func standaloneTipSlotsInvalidate()');
  assert.ok(slots.includes('if standaloneTipSlotsCacheValid {') && slots.includes('return standaloneTipSlotsCache'), '槽位列表命中缓存不再每次分配');
  assert.ok(goWindow.includes('func standaloneTipSlotsInvalidate()'), '槽位集合变化时提供失效入口');
  const create = block(goWindow, 'func standaloneCreateTipSlot(', '// standaloneCreateNextTip');
  assert.ok(create.includes('standaloneTipSlotsInvalidate()'), '新建浮窗槽位后失效缓存');
  const hover = block(goWindow, 'func standaloneTipHoverCheck()', 'func standaloneSafeCorridorContains');
  assert.ok(hover.includes('if standalonePanelHwnd == 0 || !standalonePanelVisible {\n\t\treturn\n\t}\n\tslots := standaloneTipSlots()'), '无可见面板时提前返回');
});

test('原生壳 Tick 内复用宿主状态查询', () => {
  for (const marker of ['func (s *Shell) hostAlive(', 'func (s *Shell) hostForeground(', 'func (s *Shell) selfForeground(', 'func (s *Shell) hostMinimizedNow(']) {
    assert.ok(shellGo.includes(marker), `缺少 Tick 内缓存查询 ${marker}`);
  }
  const tick = block(shellGo, 'func (s *Shell) Tick()', '// hostAlive 返回宿主进程是否存活');
  assert.ok(tick.includes('s.tickCaching = true') && tick.includes('defer func() {') && tick.includes('s.tickCaching = false'), 'Tick 结束（含提前返回）重置缓存');
  assert.ok(tick.includes('alive := s.hostAlive(s.profile)') && tick.includes('active := s.selfForeground() || s.hostForeground(s.profile)') && tick.includes('hostMinimized := s.hostMinimizedNow(s.profile)'), 'Tick 通过缓存查询宿主状态');
  const owner = block(shellGo, 'func (s *Shell) refreshRobotOwner()', 'func (s *Shell) anchorRect()');
  assert.ok(owner.includes('s.hostForeground(candidate.Profile)') && owner.includes('s.selfForeground()'), '归属判定复用本轮前台查询');
});

test('macOS 宿主查询短缓存与置顶状态去重', () => {
  assert.ok(darwin.includes('WDD_HOST_CACHE_TTL') && darwin.includes('hostCacheRefresh('), '宿主 PID 与窗口矩形按短 TTL 缓存');
  assert.ok(darwin.includes('g_host_cache_rect_computed'), '一次 Tick 内窗口列表只遍历一次');
  const minimized = block(darwin, 'int platform_host_minimized(', 'int platform_self_foreground(');
  assert.ok(minimized.includes('hostCacheRefresh(nsProfile)') && minimized.includes('platform_host_window_rect(profile, &x, &y, &w, &h)') && !minimized.includes('CGWindowListCopyWindowInfo'), '最小化判定复用窗口矩形缓存不二次全屏快照');
  const panelTop = block(darwin, 'void platform_panel_topmost(', 'void platform_focus_panel(');
  assert.ok(panelTop.includes('shell.panelTopApplied && shell.panelTop == wantTop && shell.panelTopShown == shown') && panelTop.includes('shell.panelWindow.level = wantTop'), '面板置顶只在状态变化时设置 level 与 orderFront');
  const robotTop = block(darwin, 'void platform_robot_topmost(', 'void platform_begin_panel_drag(');
  assert.ok(robotTop.includes('shell.robotTopApplied && shell.robotTop == wantTop && shell.robotTopShown == shown') && robotTop.includes('shell.robotWindow.level = wantTop'), '机器人置顶只在状态变化时设置 level 与 orderFront');
});

test('Linux 原生壳 X11 atom 缓存、置顶去重与窗口移动去重', () => {
  assert.ok(linux.includes('static Atom x11_atom(Display *dpy, Atom *slot, const char *name)'), 'X11 atom 延迟缓存');
  for (const atomName of ['g_atom_active_window', 'g_atom_wm_pid', 'g_atom_client_list_stacking', 'g_atom_client_list', 'g_atom_wm_state']) {
    assert.ok(linux.includes(atomName), `缺少 atom 缓存 ${atomName}`);
  }
  const getProp = block(linux, 'static unsigned char *x11_get_property(', 'static Window x11_active_window(');
  assert.ok(!getProp.includes('XInternAtom'), '属性读取不再每窗口 XInternAtom 往返');
  const topmost = block(linux, 'static void apply_topmost(', 'static gboolean on_delete_event(');
  assert.ok(topmost.includes('if (*state == top) return;') && !topmost.includes('gdk_window_raise(gtk_widget_get_window(win));\n    return;'), '相同置顶状态不每 tick 重复 raise');
  assert.ok(linux.includes('static void panel_move_if_needed(') && linux.includes('static void robot_move_if_needed('), '窗口移动按位置变化去重');
  const focus = block(linux, 'void platform_focus_panel(', 'void platform_set_robot_rect(');
  assert.ok(!focus.includes('gtk_window_move'), 'focus_panel 不再多余 move');
  const rect = block(linux, 'void platform_set_panel_rect(', 'void platform_show_panel(');
  assert.ok(rect.includes('if (resized) gtk_window_resize(') && rect.includes('panel_move_if_needed(x, y)'), '面板矩形只在尺寸/位置变化时调用原生接口');
  const robotRect = block(linux, 'void platform_set_robot_rect(', 'void platform_show_robot(');
  assert.ok(robotRect.includes('if (resized) gtk_window_resize(') && robotRect.includes('robot_move_if_needed(x, y)'), '机器人矩形只在尺寸/位置变化时调用原生接口');
  const pids = block(linux, 'static int collect_host_pids(', 'static gboolean pid_in_list(');
  assert.ok(pids.includes('now - g_host_cache.at_ms < 500'), '宿主 PID 缓存放宽到 500ms');
  const hostWin = block(linux, 'static unsigned long x11_host_window_for(', 'static gboolean host_window_rect_for(');
  assert.ok(hostWin.includes('g_host_win_cache') && hostWin.includes('now - g_host_win_cache.at_ms < 80'), '宿主窗口查询短缓存复用同一 Tick 结果');
});
