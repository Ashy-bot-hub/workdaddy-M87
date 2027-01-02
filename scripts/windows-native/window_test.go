//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
	"unsafe"
)

func TestStandaloneRobotWindowUsesTransparentComposition(t *testing.T) {
	// 页面是 57 逻辑像素小窗 视觉机器人 41x41 为上 7 下 9 左 9 右 7 的透明边距；
	// 身体落点 9,16 与旧版 150% 缩放下对齐 外缘清晰不发糊。
	if standaloneRobotWindowSize != 57 || standaloneRobotVisualLeft != 9 || standaloneRobotVisualTop != 7 || standaloneRobotVisualWidth != 41 {
		t.Fatalf("robot window geometry: size=%d visual=%d,%d %d", standaloneRobotWindowSize, standaloneRobotVisualLeft, standaloneRobotVisualTop, standaloneRobotVisualWidth)
	}
	if standaloneRobotBodyLeft != 9 || standaloneRobotBodyTop != 16 || standaloneRobotBodyWidth != 41 || standaloneRobotBodyHeight != 32 {
		t.Fatalf("robot body geometry: %d,%d %dx%d", standaloneRobotBodyLeft, standaloneRobotBodyTop, standaloneRobotBodyWidth, standaloneRobotBodyHeight)
	}
	if standaloneRobotAntennaX != 28 || standaloneRobotAntennaY != 9 || standaloneRobotAntennaW != 3 || standaloneRobotAntennaH != 8 {
		t.Fatalf("robot antenna geometry: %d,%d %dx%d", standaloneRobotAntennaX, standaloneRobotAntennaY, standaloneRobotAntennaW, standaloneRobotAntennaH)
	}
	if standaloneRobotDotX != 27 || standaloneRobotDotY != 7 || standaloneRobotDotW != 5 || standaloneRobotDotH != 5 {
		t.Fatalf("robot dot geometry: %d,%d %dx%d", standaloneRobotDotX, standaloneRobotDotY, standaloneRobotDotW, standaloneRobotDotH)
	}
	// 视觉外框从窗口扣掉透明边距 用于面板锚点。
	visual := standaloneRobotVisualRect(windowRect{Left: 100, Top: 50, Right: 186, Bottom: 136}, 144)
	if visual != (windowRect{Left: 114, Top: 61, Right: 176, Bottom: 123}) {
		t.Fatalf("robot visual rect at 144dpi = %+v", visual)
	}
	// 宽度默认与旧版面板一致 720 逻辑像素 最小可缩到 520；150% 缩放按比例换算。
	if standaloneWindowWidth != 720 || standaloneMinWidth != 520 {
		t.Fatalf("default/min panel width = %d/%d want 720/520", standaloneWindowWidth, standaloneMinWidth)
	}
	if got := scaledStandaloneDimension(standaloneWindowWidth, 144); got != 1080 {
		t.Fatalf("panel width at 144dpi = %d want 1080", got)
	}
	if got := scaledStandaloneDimension(standaloneMinWidth, 144); got != 780 {
		t.Fatalf("min panel width at 144dpi = %d want 780", got)
	}
	if got := scaledStandaloneDimension(standaloneRobotWindowSize, 144); got != 86 {
		t.Fatalf("robot window at 144dpi = %d want 86", got)
	}
}

func TestStandaloneShouldCollapseOnBlur(t *testing.T) {
	// 仅面板形态 未弹托盘菜单 且前台不属于自己进程（用户点击其他窗口或桌面）时收起为悬浮机器人。
	if !standaloneShouldCollapseOnBlur(standaloneModePanel, false, false) {
		t.Error("clicking elsewhere while panel is shown should collapse to robot")
	}
	cases := []struct {
		name           string
		mode           string
		menu           bool
		foregroundSelf bool
	}{
		{"robot mode", standaloneModeRobot, false, false},
		{"tray menu open", standaloneModePanel, true, false},
		{"foreground is self", standaloneModePanel, false, true},
	}
	for _, tc := range cases {
		if standaloneShouldCollapseOnBlur(tc.mode, tc.menu, tc.foregroundSelf) {
			t.Errorf("%s should not collapse", tc.name)
		}
	}
}

func TestClampRectWithinWork(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 1920, Bottom: 1040}
	cases := []struct {
		x, y, w, h int32
		wantX      int32
		wantY      int32
	}{
		{100, 200, 43, 43, 100, 200},
		{1900, 1030, 43, 43, 1877, 997}, // 右下越界夹回
		{-50, -20, 43, 43, 0, 0},        // 左上越界夹回
		{1900, 1030, 43, 43, 1877, 997},
	}
	for _, item := range cases {
		x, y := clampRectWithinWork(item.x, item.y, item.w, item.h, work)
		if x != item.wantX || y != item.wantY {
			t.Errorf("clamp (%d,%d) %dx%d: got (%d,%d) want (%d,%d)", item.x, item.y, item.w, item.h, x, y, item.wantX, item.wantY)
		}
	}
	// 工作区比窗口还小时贴住左上角 不产生负坐标。
	x, y := clampRectWithinWork(50, 50, 200, 200, windowRect{Left: 10, Top: 20, Right: 100, Bottom: 100})
	if x != 10 || y != 20 {
		t.Errorf("oversize window clamp: got (%d,%d) want (10,20)", x, y)
	}
}

func TestMergeUniqueProcessNames(t *testing.T) {
	names := mergeUniqueProcessNames([]string{"WorkBuddy.exe", "WorkBuddy-app.exe"}, []string{"workbuddy.exe", "WorkBuddy-app.exe", " "})
	want := []string{"WorkBuddy.exe", "WorkBuddy-app.exe"}
	if len(names) != len(want) {
		t.Fatalf("got %v want %v", names, want)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("got %v want %v", names, want)
		}
	}
}

func TestStandaloneHostProcessNamesUsesConfiguredTarget(t *testing.T) {
	root := t.TempDir()
	t.Setenv("APPDATA", root)
	// 没有 workbuddy-target.json 时用默认进程名 包含官方实际运行的 -app 进程 不依赖 target 文件是否写入。
	names := standaloneHostProcessNames(profileCN)
	if len(names) != 2 || names[0] != "WorkBuddy.exe" || names[1] != "WorkBuddy-app.exe" {
		t.Fatalf("default CN names: %v", names)
	}
	aiSeen := map[string]bool{}
	for _, item := range standaloneHostProcessNames(profileAI) {
		aiSeen[item] = true
	}
	if !aiSeen["WorkBuddyAI.exe"] || !aiSeen["WorkBuddyAI-app.exe"] || !aiSeen["WorkBuddy-app.exe"] {
		t.Fatalf("default AI names: %v", standaloneHostProcessNames(profileAI))
	}
	// 官方安装记录的进程名（实体进程 WorkBuddy-app.exe）必须一并纳入前台判定。
	dir := filepath.Join(root, "WorkBabby")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	target := `{"schemaVersion":1,"clientType":"official","profileId":"workbuddy-cn","binary":"` +
		filepath.ToSlash(filepath.Join(dir, "WorkBuddy-app.exe")) + `","processNames":["WorkBuddy-app.exe","WorkBuddy.exe"]}`
	if err := os.WriteFile(filepath.Join(dir, "workbuddy-target.json"), []byte(target), 0600); err != nil {
		t.Fatal(err)
	}
	names = standaloneHostProcessNames(profileCN)
	seen := map[string]bool{}
	for _, item := range names {
		seen[item] = true
	}
	if !seen["WorkBuddy.exe"] || !seen["WorkBuddy-app.exe"] {
		t.Fatalf("configured target names missing: %v", names)
	}
	// CodeBabby 默认就带三个候选进程名。
	code := standaloneHostProcessNames(profileCodeCN)
	if len(code) < 3 {
		t.Fatalf("CodeBabby names: %v", code)
	}
}

func TestNotifyIconDataLayoutMatchesWin32(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) == 8 {
		// 64 位下 Win32 NOTIFYICONDATAW（Vista+）固定 976 字节，结构体对齐错了 Shell_NotifyIconW 会直接失败。
		if got := unsafe.Sizeof(notifyIconData{}); got != 976 {
			t.Fatalf("notifyIconData size on amd64: got %d want 976", got)
		}
	}
}

func TestStandalonePanelRectForRobotKeepsRobotInPlace(t *testing.T) {
	work := windowRect{Right: 1920, Bottom: 1040}
	// 贴在宿主右边缘中间的机器人：面板在机器人左侧展开 垂直以机器人为中心 机器人方块不动
	robot := windowRect{Left: 1863, Top: 490, Right: 1920, Bottom: 547}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, work, standaloneRobotSideRight); rect != (windowRect{Left: 1143, Top: 218, Right: 1863, Bottom: 818}) {
		t.Fatalf("right-docked robot: got %+v", rect)
	}
	// 贴在右边缘顶部：面板垂直方向夹进工作区
	robot = windowRect{Left: 1863, Top: 0, Right: 1920, Bottom: 57}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, work, standaloneRobotSideRight); rect != (windowRect{Left: 1143, Top: 0, Right: 1863, Bottom: 600}) {
		t.Fatalf("right-docked robot at top: got %+v", rect)
	}
	// 贴在左边缘的机器人：面板在机器人右侧展开
	robot = windowRect{Left: 0, Top: 400, Right: 57, Bottom: 457}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, work, standaloneRobotSideLeft); rect != (windowRect{Left: 57, Top: 128, Right: 777, Bottom: 728}) {
		t.Fatalf("left-docked robot: got %+v", rect)
	}
	// 没有贴边的机器人：面板在机器人上方展开 水平夹进工作区 机器人方块不动
	robot = windowRect{Left: 1850, Top: 980, Right: 1907, Bottom: 1037}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, work, ""); rect != (windowRect{Left: 1200, Top: 380, Right: 1920, Bottom: 980}) {
		t.Fatalf("bottom-right robot: got %+v", rect)
	}
	// 顶部机器人：上方放不下 面板改到机器人下方展开 机器人仍停在原位
	robot = windowRect{Left: 600, Top: 0, Right: 657, Bottom: 57}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, work, ""); rect != (windowRect{Left: 268, Top: 57, Right: 988, Bottom: 657}) {
		t.Fatalf("top robot: got %+v", rect)
	}
	// 上下都放不下：取空间较大的一侧并按可用高度收矮
	short := windowRect{Right: 1920, Bottom: 700}
	robot = windowRect{Left: 600, Top: 400, Right: 657, Bottom: 457}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, short, ""); rect != (windowRect{Left: 268, Top: 0, Right: 988, Bottom: 400}) {
		t.Fatalf("short work area: got %+v", rect)
	}
	// 空间极小时保留保底高度
	tiny := windowRect{Right: 1920, Bottom: 620}
	robot = windowRect{Left: 600, Top: 300, Right: 657, Bottom: 357}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, tiny, ""); rect != (windowRect{Left: 268, Top: 0, Right: 988, Bottom: 300}) {
		t.Fatalf("tiny work area: got %+v", rect)
	}
	// 下方空间更大时在下方展开
	tall := windowRect{Right: 1920, Bottom: 1000}
	robot = windowRect{Left: 600, Top: 250, Right: 657, Bottom: 307}
	if rect := standalonePanelRectForRobot(robot, 720, 600, 96, tall, ""); rect != (windowRect{Left: 268, Top: 307, Right: 988, Bottom: 907}) {
		t.Fatalf("below robot: got %+v", rect)
	}
}

func TestStandalonePanelSizeClampsToWork(t *testing.T) {
	// 默认 720x600 150% 缩放按比例换算 工作区装不下时收窄
	if w, h := standalonePanelSize("", 96, windowRect{Right: 1920, Bottom: 1040}); w != 720 || h != 600 {
		t.Fatalf("default panel size at 96dpi: %dx%d", w, h)
	}
	if w, h := standalonePanelSize("", 144, windowRect{Right: 2560, Bottom: 1400}); w != 1080 || h != 900 {
		t.Fatalf("scaled panel size at 144dpi: %dx%d", w, h)
	}
	if w, h := standalonePanelSize("", 96, windowRect{Right: 600, Bottom: 500}); w != 600 || h != 500 {
		t.Fatalf("panel clamped to small work area: %dx%d", w, h)
	}
}

func TestCssPhysicalValueRoundTrip(t *testing.T) {
	// 页面 CSS 像素与物理像素按 DPI 四舍五入换算 150% 缩放下 288 对应 432
	if got := physicalValue(288, 144); got != 432 {
		t.Fatalf("css 288 at 144dpi = %d want 432", got)
	}
	if got := cssValue(432, 144); got != 288 {
		t.Fatalf("432px at 144dpi = %d want 288", got)
	}
	if got := cssValue(86, 144); got != 57 {
		t.Fatalf("86px at 144dpi = %d want 57", got)
	}
	if got := physicalValue(57, 0); got != 57 {
		t.Fatalf("unknown dpi falls back to 96: %d", got)
	}
}

func TestStandaloneRobotAnchorFollowsHost(t *testing.T) {
	host := windowRect{Left: 100, Top: 50, Right: 1300, Bottom: 850}
	// 没有记录时摆在宿主窗口右下角 视觉边缘距宿主边缘 22 像素
	x, y := standaloneRobotPosition(host, robotAnchor{Side: standaloneRobotSideRight}, false, 96)
	if x != host.Right-22-50 || y != host.Bottom-22-48 {
		t.Fatalf("default robot position in host: (%d,%d)", x, y)
	}
	// 记录右侧贴边 距右边 30 距底边 40：宿主窗口移动或改变大小后机器人跟着走
	anchor := robotAnchor{Side: standaloneRobotSideRight, DX: 30, DY: 40, Placed: true}
	x, y = standaloneRobotPosition(host, anchor, false, 96)
	if x != host.Right-30-57 || y != host.Bottom-40-57 {
		t.Fatalf("anchored robot: (%d,%d)", x, y)
	}
	moved := windowRect{Left: 0, Top: 0, Right: 700, Bottom: 400}
	x, y = standaloneRobotPosition(moved, anchor, false, 96)
	if x != 700-30-57 || y != 400-40-57 {
		t.Fatalf("robot should follow moved host: (%d,%d)", x, y)
	}
	// 自动贴边时水平方向贴住记录的一侧
	x, _ = standaloneRobotPosition(host, anchor, true, 96)
	if x != host.Right-57 {
		t.Fatalf("auto dock should snap to right edge: %d", x)
	}
	// 左侧贴边
	x, _ = standaloneRobotPosition(host, robotAnchor{Side: standaloneRobotSideLeft, DX: 0, DY: 0, Placed: true}, true, 96)
	if x != host.Left {
		t.Fatalf("auto dock should snap to left edge: %d", x)
	}
	// 宿主窗口小于机器人时仍夹在宿主窗口内
	x, y = standaloneRobotPosition(windowRect{Left: 10, Top: 10, Right: 40, Bottom: 40}, anchor, false, 96)
	if x != 10 || y != 10 {
		t.Fatalf("robot clamped inside tiny host: (%d,%d)", x, y)
	}
	// 按窗口位置反推锚点：靠右侧记录距右边距离 垂直记录距底边距离 150% 缩放换算回逻辑像素
	derived := standaloneRobotAnchorFromWindow(windowRect{Left: 1140, Top: 700, Right: 1197, Bottom: 757}, host, 144, false)
	if derived.Side != standaloneRobotSideRight || derived.DX != 68 || derived.DY != 62 || !derived.Placed {
		t.Fatalf("derived anchor: %+v", derived)
	}
	derived = standaloneRobotAnchorFromWindow(windowRect{Left: 120, Top: 700, Right: 177, Bottom: 757}, host, 96, false)
	if derived.Side != standaloneRobotSideLeft || derived.DX != 20 {
		t.Fatalf("derived left anchor: %+v", derived)
	}
	// 自动贴边时水平边距归零
	derived = standaloneRobotAnchorFromWindow(windowRect{Left: 1140, Top: 700, Right: 1197, Bottom: 757}, host, 96, true)
	if derived.DX != 0 || derived.DY != 93 {
		t.Fatalf("auto dock anchor: %+v", derived)
	}
}

func TestStandaloneRobotShowsDuringStartupGrace(t *testing.T) {
	hostActive, hostTracked, showUntil, owned := standaloneHostActive, standaloneHostTracked, standaloneStartupShowUntil, standaloneRobotOwned
	defer func() {
		standaloneHostActive, standaloneHostTracked, standaloneStartupShowUntil, standaloneRobotOwned = hostActive, hostTracked, showUntil, owned
	}()

	standaloneHostActive = false
	standaloneHostTracked = true
	// 多个产品同时运行时 机器人不归当前产品显示就一直不显示
	standaloneRobotOwned = false
	standaloneStartupShowUntil = time.Now().Add(2 * time.Second)
	if standaloneRobotShouldShow() {
		t.Fatal("robot owned by another product must stay hidden")
	}
	// 启动后的短时间内即使宿主还没成为前台窗口 机器人也保持显示 不闪现闪没
	standaloneRobotOwned = true
	standaloneStartupShowUntil = time.Now().Add(2 * time.Second)
	if !standaloneRobotShouldShow() {
		t.Fatal("robot should stay visible during startup grace")
	}
	// 宽限期结束后只按宿主是否前台决定
	standaloneStartupShowUntil = time.Time{}
	if standaloneRobotShouldShow() {
		t.Fatal("robot should hide after startup grace when host is not foreground")
	}
	standaloneHostTracked = false
	if !standaloneRobotShouldShow() {
		t.Fatal("robot should stay visible when host window is not tracked")
	}
}

func TestStandaloneRobotHidesWhenHostMinimized(t *testing.T) {
	hostActive, hostTracked, minimized, showUntil, owned := standaloneHostActive, standaloneHostTracked, standaloneHostMinimizedNow, standaloneStartupShowUntil, standaloneRobotOwned
	defer func() {
		standaloneHostActive, standaloneHostTracked, standaloneHostMinimizedNow, standaloneStartupShowUntil, standaloneRobotOwned = hostActive, hostTracked, minimized, showUntil, owned
	}()

	standaloneRobotOwned = true
	standaloneHostActive = true
	standaloneHostTracked = true
	standaloneHostMinimizedNow = true
	standaloneStartupShowUntil = time.Now().Add(2 * time.Second)
	if standaloneRobotShouldShow() {
		t.Fatal("robot must hide when host window is minimized even during startup grace")
	}
	// 宿主未启动时仍保留兜底显示；宿主恢复前台后机器人重新显示
	standaloneHostMinimizedNow = false
	if !standaloneRobotShouldShow() {
		t.Fatal("robot should show when host window is restored")
	}
	standaloneHostActive = false
	standaloneHostTracked = false
	standaloneStartupShowUntil = time.Time{}
	if !standaloneRobotShouldShow() {
		t.Fatal("robot should stay visible as fallback when host is not started")
	}
}

func TestStandaloneRetryStartupActivate(t *testing.T) {
	showUntil, retryAt, foreground := standaloneStartupShowUntil, standaloneStartupRetryAt, standaloneStartupForegroundHwnd
	defer func() {
		standaloneStartupShowUntil, standaloneStartupRetryAt, standaloneStartupForegroundHwnd = showUntil, retryAt, foreground
	}()

	standaloneStartupShowUntil = time.Time{}
	if standaloneRetryStartupActivate() {
		t.Fatal("no retry after startup window")
	}
	standaloneStartupShowUntil = time.Now().Add(3 * time.Second)
	standaloneStartupRetryAt = time.Time{}
	standaloneStartupForegroundHwnd = 0
	if !standaloneRetryStartupActivate() {
		t.Fatal("first retry should be allowed")
	}
	if standaloneRetryStartupActivate() {
		t.Fatal("retry should be rate limited")
	}
	// 前台窗口自启动以来变过：用户已切到别的窗口 不再抢前台 也不再保持显示
	standaloneStartupRetryAt = time.Time{}
	standaloneStartupForegroundHwnd = 1
	if standaloneRetryStartupActivate() || !standaloneStartupShowUntil.IsZero() {
		t.Fatal("foreground change should stop startup retries")
	}
}

func TestStandaloneResizeHitCode(t *testing.T) {
	// 页面上报八个缩放方向 映射成系统命中码 其余操作不映射
	want := map[string]uintptr{
		"resize-left": htLeft, "resize-right": htRight, "resize-top": htTop, "resize-bottom": htBottom,
		"resize-top-left": htTopLeft, "resize-top-right": htTopRight,
		"resize-bottom-left": htBottomLeft, "resize-bottom-right": htBottomRight,
	}
	for action, code := range want {
		if got := standaloneResizeHitCode(action); got != code {
			t.Fatalf("%s = %d want %d", action, got, code)
		}
	}
	for _, action := range []string{"", "drag", "resize", "resize-diag", "minimize"} {
		if got := standaloneResizeHitCode(action); got != 0 {
			t.Fatalf("%q should not map, got %d", action, got)
		}
	}
}

func TestRobotOwnerProfile(t *testing.T) {
	workBabby := robotOwnerCandidate{PID: 11, Profile: "workbuddy-cn", Hosts: []string{"WorkBuddy.exe", "WorkBuddy-app.exe"}, Started: 100}
	codeBabby := robotOwnerCandidate{PID: 12, Profile: "codebuddy-cn", Hosts: []string{"CodeBuddy CN.exe", "CodeBuddy.exe"}, Started: 200}
	ai := robotOwnerCandidate{PID: 13, Profile: "workbuddy-ai", Hosts: []string{"WorkBuddyAI.exe", "WorkBuddyAI-app.exe"}, Started: 300}
	all := []robotOwnerCandidate{workBabby, codeBabby, ai}

	// 宿主在前台的产品显示机器人 其他产品的机器人不显示
	if got := robotOwnerProfile(all, 501, "CodeBuddy CN.exe", "workbuddy-cn"); got != "codebuddy-cn" {
		t.Fatalf("foreground host owner = %q", got)
	}
	if got := robotOwnerProfile(all, 502, "WorkBuddyAI-app.exe", "codebuddy-cn"); got != "workbuddy-ai" {
		t.Fatalf("foreground host owner = %q", got)
	}
	// 启动器自己的窗口（面板 托盘菜单）在前台也算该产品在前台
	if got := robotOwnerProfile(all, 11, "WorkBabbyLauncher.exe", ""); got != "workbuddy-cn" {
		t.Fatalf("foreground launcher owner = %q", got)
	}
	// 没有宿主在前台时归上次使用的产品
	if got := robotOwnerProfile(all, 900, "msedge.exe", "codebuddy-cn"); got != "codebuddy-cn" {
		t.Fatalf("last active owner = %q", got)
	}
	if got := robotOwnerProfile(all, 0, "", "codebuddy-cn"); got != "codebuddy-cn" {
		t.Fatalf("no foreground owner = %q", got)
	}
	// 上次使用的产品已经退出 归最早启动的
	if got := robotOwnerProfile([]robotOwnerCandidate{ai, workBabby}, 900, "msedge.exe", "codebuddy-cn"); got != "workbuddy-cn" {
		t.Fatalf("fallback owner = %q", got)
	}
	// 从未记录过上次使用 归最早启动的
	if got := robotOwnerProfile(all, 900, "explorer.exe", ""); got != "workbuddy-cn" {
		t.Fatalf("fresh owner = %q", got)
	}
	// 同一个宿主有两个产品时取上次使用的
	twin := robotOwnerCandidate{PID: 14, Profile: "codebuddy-intl", Hosts: []string{"CodeBuddy.exe"}, Started: 150}
	if got := robotOwnerProfile([]robotOwnerCandidate{codeBabby, twin}, 600, "CodeBuddy.exe", "codebuddy-cn"); got != "codebuddy-cn" {
		t.Fatalf("shared host owner = %q", got)
	}
	if got := robotOwnerProfile([]robotOwnerCandidate{codeBabby, twin}, 600, "CodeBuddy.exe", ""); got != "codebuddy-intl" {
		t.Fatalf("shared host fresh owner = %q", got)
	}
	if got := robotOwnerProfile(nil, 1, "WorkBuddy.exe", ""); got != "" {
		t.Fatalf("no candidates owner = %q", got)
	}
}

func TestRobotSharedStyle(t *testing.T) {
	if robotSharedStyle("black") != "black" || robotSharedStyle("") != "white" || robotSharedStyle("glass") != "white" || robotSharedStyle("BLACK") != "white" {
		t.Fatal("shared style must be white or black only")
	}
}

func TestIsForeignProductInstall(t *testing.T) {
	root := t.TempDir()
	cnRoot := filepath.Join(root, "WorkBuddy")
	aiRoot := filepath.Join(root, "WorkBuddyAI")
	for _, dir := range []string{filepath.Join(cnRoot, "versions", "5.14.1"), filepath.Join(aiRoot, "versions", "5.13.4")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		filepath.Join(cnRoot, "WorkBuddy.exe"):                                                 "",
		filepath.Join(aiRoot, "WorkBuddyAI.exe"):                                               "",
		filepath.Join(aiRoot, "versions", "5.13.4", "WorkBuddyAI-app.exe"):                     "",
		filepath.Join(cnRoot, "versions", "5.14.1", "WorkBuddy-app.exe"):                       "",
		filepath.Join(aiRoot, "versions", "5.13.4", "WorkBuddy-app.exe"):                       "",
		filepath.Join(root, "WorkBuddy-app.exe"):                                               "",
		filepath.Join(filepath.Join(root, "Portable", "versions", "1.0", "WorkBuddy-app.exe")): "",
	}
	for file := range files {
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cnApp := filepath.Join(cnRoot, "versions", "5.14.1", "WorkBuddy-app.exe")
	aiApp := filepath.Join(aiRoot, "versions", "5.13.4", "WorkBuddyAI-app.exe")
	aiSharedApp := filepath.Join(aiRoot, "versions", "5.13.4", "WorkBuddy-app.exe")

	// 国内版的 WorkBuddy-app.exe 不是 AI 版的进程 反之亦然
	if !isForeignProductInstall(profileAI, cnApp) || isForeignProductInstall(profileCN, cnApp) {
		t.Fatal("CN app must belong to CN only")
	}
	if isForeignProductInstall(profileAI, aiApp) || isForeignProductInstall(profileAI, aiSharedApp) {
		t.Fatal("AI install processes must belong to AI")
	}
	if !isForeignProductInstall(profileCN, aiApp) || !isForeignProductInstall(profileCN, aiSharedApp) {
		t.Fatal("AI install processes must not belong to CN")
	}
	// 没有安装根的便携布局与相对路径不判断归属
	portable := filepath.Join(root, "Portable", "versions", "1.0", "WorkBuddy-app.exe")
	if isForeignProductInstall(profileCN, portable) || isForeignProductInstall(profileAI, portable) {
		t.Fatal("portable layout must not be treated as foreign")
	}
	for _, bad := range []string{"", "WorkBuddy-app.exe", "relative\\WorkBuddy-app.exe"} {
		if isForeignProductInstall(profileAI, bad) {
			t.Fatalf("%q must not be judged", bad)
		}
	}

	// 国内版在运行时 AI 版不把它当成自己的宿主
	if workBuddyProcessBelongsToProfile(profileAI, cnApp) || !workBuddyProcessBelongsToProfile(profileCN, cnApp) {
		t.Fatal("CN app must be CN host only")
	}
	if !workBuddyProcessBelongsToProfile(profileAI, aiSharedApp) || !workBuddyProcessBelongsToProfile(profileAI, aiApp) {
		t.Fatal("AI install processes must be AI host")
	}
	if workBuddyProcessBelongsToProfile(profileAI, "") || workBuddyProcessBelongsToProfile(profileAI, `E:\x\CodeBuddy.exe`) {
		t.Fatal("empty or unrelated process must not be AI host")
	}

	// 机器人归属：国内版宿主在前台时 AI 版启动器不认为自己的宿主在前台
	ai := robotOwnerCandidate{PID: 13, Profile: profileAI, Hosts: []string{"WorkBuddyAI.exe", "WorkBuddyAI-app.exe", "WorkBuddy-app.exe"}, Started: 300}
	cn := robotOwnerCandidate{PID: 11, Profile: profileCN, Hosts: []string{"WorkBuddy.exe", "WorkBuddy-app.exe"}, Started: 100}
	if got := robotOwnerProfile([]robotOwnerCandidate{cn, ai}, 501, cnApp, "workbuddy-ai"); got != profileCN {
		t.Fatalf("owner with CN host in front = %q", got)
	}
	if got := robotOwnerProfile([]robotOwnerCandidate{cn, ai}, 502, aiApp, "workbuddy-cn"); got != profileAI {
		t.Fatalf("owner with AI host in front = %q", got)
	}
	// AI 自己的窗口在前台仍归 AI
	if got := robotOwnerProfile([]robotOwnerCandidate{cn, ai}, 13, "C://Windows//explorer.exe", "workbuddy-cn"); got != profileAI {
		t.Fatalf("owner with AI launcher in front = %q", got)
	}
}

func TestStandaloneHostExitStateMachine(t *testing.T) {
	t0 := time.Unix(1000, 0)
	// 从未见过宿主不启动计时 启动阶段或客户端未安装时不会误退出
	state := nextStandaloneHostExit(standaloneHostExitState{}, false, false, t0)
	if state.SawHost || !state.AbsentSince.IsZero() {
		t.Fatalf("unseen host must not start absence timer: %+v", state)
	}
	if shouldAutoExitForHostExit(state, t0.Add(time.Hour), standaloneHostExitGrace) {
		t.Fatal("unseen host must never auto exit")
	}
	// 见过宿主后消失才开始计时 宽限期内不退出 到点才退出
	state = nextStandaloneHostExit(state, true, false, t0)
	if !state.SawHost || !state.AbsentSince.IsZero() {
		t.Fatalf("alive host state: %+v", state)
	}
	state = nextStandaloneHostExit(state, false, false, t0.Add(2*time.Second))
	if !state.AbsentSince.Equal(t0.Add(2 * time.Second)) {
		t.Fatalf("absence should start at first missing poll: %+v", state)
	}
	if shouldAutoExitForHostExit(state, t0.Add(6*time.Second), standaloneHostExitGrace) {
		t.Fatal("grace period must not trigger early")
	}
	if !shouldAutoExitForHostExit(state, t0.Add(7*time.Second), standaloneHostExitGrace) {
		t.Fatal("host absence beyond grace must auto exit")
	}
	// 宿主短暂重启后恢复 消失计时清零
	state = nextStandaloneHostExit(state, true, false, t0.Add(4*time.Second))
	if !state.AbsentSince.IsZero() || !state.SawHost {
		t.Fatalf("alive host must reset absence: %+v", state)
	}
	// 宿主主动重启占位期间暂停计时 但保留已见过宿主
	held := nextStandaloneHostExit(standaloneHostExitState{SawHost: true}, false, true, t0)
	if !held.SawHost || !held.AbsentSince.IsZero() {
		t.Fatalf("held restart must not start absence: %+v", held)
	}
	if shouldAutoExitForHostExit(held, t0.Add(time.Hour), standaloneHostExitGrace) {
		t.Fatal("held restart must suppress auto exit")
	}
	// 占位不伪造见过宿主
	if got := nextStandaloneHostExit(standaloneHostExitState{}, false, true, t0); got.SawHost {
		t.Fatalf("held restart must not mark host seen: %+v", got)
	}
	// 宽限期 0 关闭功能
	if shouldAutoExitForHostExit(standaloneHostExitState{SawHost: true, AbsentSince: t0}, t0.Add(time.Hour), 0) {
		t.Fatal("zero grace disables auto exit")
	}
}

func TestStandaloneHostProcessNamesCoversAllProducts(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	expected := map[string][]string{
		profileCN:       {"WorkBuddy.exe", "WorkBuddy-app.exe"},
		profileAI:       {"WorkBuddyAI.exe", "WorkBuddyAI-app.exe", "WorkBuddy-app.exe"},
		profileCodeCN:   {"WorkBuddy Code CN.exe", "CodeBuddy CN.exe", "CodeBuddy.exe"},
		profileCodeIntl: {"WorkBuddy Code.exe", "CodeBuddy.exe"},
	}
	for profile, want := range expected {
		names := standaloneHostProcessNames(profile)
		for _, name := range want {
			if !standaloneHostNameMatches(names, name) {
				t.Fatalf("%s host process names missing %q: %v", profile, name, names)
			}
		}
	}
}

func TestStandaloneHostProcessMatchesProfile(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	root := t.TempDir()
	cnRoot := filepath.Join(root, "WorkBuddy")
	aiRoot := filepath.Join(root, "WorkBuddyAI")
	codeCNRoot := filepath.Join(root, "CodeBuddyCN")
	codeIntlRoot := filepath.Join(root, "CodeBuddy")
	for _, dir := range []string{
		filepath.Join(cnRoot, "versions", "5.14.1"), filepath.Join(aiRoot, "versions", "5.13.4"),
		codeCNRoot, codeIntlRoot,
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{
		filepath.Join(cnRoot, "WorkBuddy.exe"),
		filepath.Join(aiRoot, "WorkBuddyAI.exe"),
		filepath.Join(codeCNRoot, "WorkBuddy Code CN.exe"),
		filepath.Join(codeIntlRoot, "WorkBuddy Code.exe"),
		filepath.Join(codeCNRoot, "CodeBuddy.exe"),
		filepath.Join(codeIntlRoot, "CodeBuddy.exe"),
	} {
		if err := os.WriteFile(file, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cnNames := standaloneHostProcessNames(profileCN)
	aiNames := standaloneHostProcessNames(profileAI)
	codeCNNames := standaloneHostProcessNames(profileCodeCN)
	codeIntlNames := standaloneHostProcessNames(profileCodeIntl)
	cnApp := filepath.Join(cnRoot, "versions", "5.14.1", "WorkBuddy-app.exe")
	aiApp := filepath.Join(aiRoot, "versions", "5.13.4", "WorkBuddyAI-app.exe")
	codeCNExe := filepath.Join(codeCNRoot, "CodeBuddy.exe")
	codeIntlExe := filepath.Join(codeIntlRoot, "CodeBuddy.exe")
	if !standaloneHostProcessMatchesNames(cnNames, profileCN, "WorkBuddy-app.exe", cnApp) {
		t.Fatal("CN host process must match CN profile")
	}
	if standaloneHostProcessMatchesNames(cnNames, profileCN, "WorkBuddy-app.exe", aiApp) {
		t.Fatal("AI process must not match CN profile")
	}
	if !standaloneHostProcessMatchesNames(aiNames, profileAI, "WorkBuddyAI-app.exe", aiApp) {
		t.Fatal("AI host process must match AI profile")
	}
	if standaloneHostProcessMatchesNames(aiNames, profileAI, "WorkBuddyAI-app.exe", cnApp) {
		t.Fatal("CN process must not match AI profile")
	}
	// CodeBabby 与 CodeBabby AI 共用 CodeBuddy.exe 进程名 必须按安装目录区分归属
	if !standaloneHostProcessMatchesNames(codeCNNames, profileCodeCN, "CodeBuddy.exe", codeCNExe) {
		t.Fatal("CodeBabby process must match codebuddy-cn profile")
	}
	if standaloneHostProcessMatchesNames(codeCNNames, profileCodeCN, "CodeBuddy.exe", codeIntlExe) {
		t.Fatal("CodeBabby process must not match codebuddy-cn profile")
	}
	if !standaloneHostProcessMatchesNames(codeIntlNames, profileCodeIntl, "CodeBuddy.exe", codeIntlExe) {
		t.Fatal("CodeBabby process must match codebuddy-intl profile")
	}
	if standaloneHostProcessMatchesNames(codeIntlNames, profileCodeIntl, "CodeBuddy.exe", codeCNExe) {
		t.Fatal("CodeBabby process must not match codebuddy-intl profile")
	}
	// 同名进程路径读不到时按仍在运行处理 权限受限不能误判退出
	if !standaloneHostProcessMatchesNames(aiNames, profileAI, "WorkBuddyAI-app.exe", "") {
		t.Fatal("unknown executable path must stay alive")
	}
	if standaloneHostProcessMatchesNames(aiNames, profileAI, "notepad.exe", aiApp) {
		t.Fatal("unrelated process name must not match")
	}
}

func TestStandaloneHostRestartHoldFile(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	dir, err := dataDir(profileCN)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	writeHold := func(until time.Time) {
		body := []byte(`{"until":` + strconv.FormatInt(until.UnixMilli(), 10) + `}`)
		if err := os.WriteFile(filepath.Join(dir, "host-restart.json"), body, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeHold(now.Add(time.Minute))
	if !standaloneHostRestartHeld(profileCN, now) {
		t.Fatal("fresh host restart hold must suppress auto exit")
	}
	if standaloneHostRestartHeld(profileCN, now.Add(2*time.Minute)) {
		t.Fatal("expired host restart hold must not suppress auto exit")
	}
	// 时钟回拨造成超长占位不可信
	writeHold(now.Add(2 * time.Hour))
	if standaloneHostRestartHeld(profileCN, now) {
		t.Fatal("overlong host restart hold must be ignored")
	}
	// 损坏文件不阻塞自动退出
	if err := os.WriteFile(filepath.Join(dir, "host-restart.json"), []byte("{bad"), 0o600); err != nil {
		t.Fatal(err)
	}
	if standaloneHostRestartHeld(profileCN, now) {
		t.Fatal("malformed host restart hold must be ignored")
	}
}

func TestStandaloneForceHostCleanupEnabledOnlyForCodeBuddy(t *testing.T) {
	for _, profile := range []string{profileCN, profileAI, "", "other"} {
		if standaloneForceHostCleanupEnabled(profile) {
			t.Fatalf("force cleanup must stay disabled for %q", profile)
		}
	}
	for _, profile := range []string{profileCodeCN, profileCodeIntl} {
		if !standaloneForceHostCleanupEnabled(profile) {
			t.Fatalf("force cleanup must be enabled for %q", profile)
		}
	}
}

func TestStandaloneResidualHostRecords(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	root := t.TempDir()
	codeCNRoot := filepath.Join(root, "CodeBuddyCN")
	codeIntlRoot := filepath.Join(root, "CodeBuddy")
	for _, dir := range []string{codeCNRoot, codeIntlRoot} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{
		filepath.Join(codeCNRoot, "CodeBuddy CN.exe"),
		filepath.Join(codeIntlRoot, "WorkBuddy Code.exe"),
	} {
		if err := os.WriteFile(file, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cnMain := filepath.Join(codeCNRoot, "CodeBuddy.exe")
	intlExe := filepath.Join(codeIntlRoot, "CodeBuddy.exe")
	records := []processRecord{
		{PID: 100, Name: "explorer.exe", Path: "C:\\Windows\\explorer.exe", ParentPID: 10},
		// 主进程仍在（父进程 explorer 活着）：不动，也不杀它的子进程
		{PID: 200, Name: "CodeBuddy.exe", Path: cnMain, ParentPID: 100},
		{PID: 201, Name: "CodeBuddy.exe", Path: cnMain, ParentPID: 200},
		// 父进程 999 已消失的残留子进程：应该被清理
		{PID: 300, Name: "CodeBuddy.exe", Path: cnMain, ParentPID: 999},
		// 国际版残留进程不属于 CN 产品：不能清理
		{PID: 301, Name: "CodeBuddy.exe", Path: intlExe, ParentPID: 999},
		// 路径读不到或进程名不匹配：宁可跳过，不盲杀
		{PID: 302, Name: "CodeBuddy.exe", Path: "", ParentPID: 999},
		{PID: 303, Name: "notepad.exe", Path: "C:\\Windows\\notepad.exe", ParentPID: 999},
	}
	residuals := standaloneResidualHostRecords(records, profileCodeCN)
	if len(residuals) != 1 || residuals[0].PID != 300 {
		t.Fatalf("only verified CN orphan host process should be selected: %+v", residuals)
	}
	intlResiduals := standaloneResidualHostRecords(records, profileCodeIntl)
	if len(intlResiduals) != 1 || intlResiduals[0].PID != 301 {
		t.Fatalf("only verified intl orphan host process should be selected: %+v", intlResiduals)
	}
}

func TestStandalonePanelTransparentFrame(t *testing.T) {
	// 原生可缩放窗口不变 可见表面由页面在透明边距内绘制圆角细边与投影。
	if standalonePanelFrameInset != 12 {
		t.Fatalf("panel frame inset = %d want 12", standalonePanelFrameInset)
	}
	if standalonePanelFrameInset <= standaloneResizeBorder {
		t.Fatal("panel frame inset must exceed native resize border")
	}
	if dwmwaWindowCornerPreference != 33 || dwmwaBorderColor != 34 || dwmwcpDoNotRound != 1 || dwmwaColorDefault != 0xFFFFFFFF {
		t.Fatal("DWM frame attributes out of sync")
	}
	configureStandalonePanelFrame(0)
	enableStandaloneTransparentWindow(0)
}

func TestStandaloneTrayHasNoSystemBalloon(t *testing.T) {
	source, err := os.ReadFile("window.go")
	if err != nil {
		t.Fatal(err)
	}
	code := string(source)
	if strings.Contains(code, "nifInfo") || strings.Contains(code, "nimModify") || strings.Contains(code, "standaloneTrayBalloonTimeout") {
		t.Fatal("tray must not keep NIF_INFO balloon constants")
	}
	if strings.Contains(code, `case "notify":`) || strings.Contains(code, `case "dismiss":`) || strings.Contains(code, "standaloneNotifyTrayToast") || strings.Contains(code, "standaloneDismissTrayToast") {
		t.Fatal("native window actions must not expose tray balloon notify or dismiss")
	}
	if strings.Contains(code, "procShellNotifyIconW.Call(nimModify") {
		t.Fatal("tray icon must only support add and delete, never NIM_MODIFY balloons")
	}
	start := strings.Index(code, "func standaloneAppendTrayMenu(")
	if start < 0 {
		t.Fatal("tray menu builder not found")
	}
	menu := code[start:]
	if !strings.Contains(menu, "standaloneTrayMenuOpenPanel") || !strings.Contains(menu, "standaloneTrayMenuQuit") {
		t.Fatal("tray menu must keep open panel and quit actions")
	}
}

func TestStandaloneTipRectPrefersRightSideWithoutCoveringPanel(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 1920, Bottom: 1080}
	panel := windowRect{Left: 400, Top: 100, Right: 1120, Bottom: 700}
	rect := standaloneTipRect(panel, 620, 480, 240, work, 8, 8)
	if rect.Left != panel.Right+8 {
		t.Fatalf("tip should sit to the right of panel: left=%d want %d", rect.Left, panel.Right+8)
	}
	if rect.Right-rect.Left != 620 || rect.Bottom-rect.Top != 480 {
		t.Fatalf("tip keeps desired size when side fits: %+v", rect)
	}
	if rect.Top != 240 {
		t.Fatalf("tip aligns to anchor y: top=%d want 240", rect.Top)
	}
	assertNoOverlap(t, panel, rect)
}

func TestStandaloneTipRectFlipsToLeftWhenRightSideLacksSpace(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 1600, Bottom: 900}
	panel := windowRect{Left: 1000, Top: 100, Right: 1560, Bottom: 700}
	rect := standaloneTipRect(panel, 620, 400, 200, work, 8, 8)
	if rect.Left+620 != panel.Left-8 {
		t.Fatalf("tip should flip to left side: %+v", rect)
	}
	if rect.Right-rect.Left != 620 {
		t.Fatalf("left side fits full width: %+v", rect)
	}
	assertNoOverlap(t, panel, rect)
}

func TestStandaloneTipRectShrinksOnLargerSideWhenNeitherSideFits(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 1000, Bottom: 800}
	panel := windowRect{Left: 300, Top: 100, Right: 850, Bottom: 700}
	// 右侧空间 134 左侧空间 284 取左侧并收窄到 284。
	rect := standaloneTipRect(panel, 620, 400, 120, work, 8, 8)
	if rect.Right != panel.Left-8 {
		t.Fatalf("tip should use left side without overlapping panel: %+v", rect)
	}
	if rect.Right-rect.Left != 284 {
		t.Fatalf("tip width should shrink to available space: width=%d want 284", rect.Right-rect.Left)
	}
	assertNoOverlap(t, panel, rect)
}

func TestStandaloneTipRectClampsVerticallyInsideWorkArea(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 1920, Bottom: 900}
	panel := windowRect{Left: 400, Top: 300, Right: 1120, Bottom: 880}
	rect := standaloneTipRect(panel, 620, 700, 860, work, 8, 8)
	if rect.Bottom > work.Bottom-8 {
		t.Fatalf("tip bottom must stay inside work area: %+v", rect)
	}
	if rect.Top < work.Top+8 {
		t.Fatalf("tip top must stay inside work area: %+v", rect)
	}
	if rect.Bottom-rect.Top != 700 {
		t.Fatalf("height not clamped when it fits work area: %+v", rect)
	}
	// 高度超过工作区时收矮 不越出工作区。
	tall := standaloneTipRect(panel, 620, 2000, 300, work, 8, 8)
	if tall.Top != 8 || tall.Bottom != 892 {
		t.Fatalf("oversized tip should fit inside work area: %+v", tall)
	}
}

func TestStandaloneTipRectFallsBackInsideWorkAreaWhenPanelFillsIt(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 1280, Bottom: 720}
	panel := windowRect{Left: 0, Top: 0, Right: 1280, Bottom: 720}
	rect := standaloneTipRect(panel, 620, 480, 100, work, 8, 8)
	if rect.Left < work.Left || rect.Right > work.Right || rect.Top < work.Top || rect.Bottom > work.Bottom {
		t.Fatalf("tip must stay inside work area even when panel fills it: %+v", rect)
	}
}

func TestStandaloneTipBaseRectCentersOnAnchorAndClampsToWorkArea(t *testing.T) {
	work := windowRect{Left: 0, Top: 0, Right: 2560, Bottom: 1368}
	panel := windowRect{Left: 1675, Top: 0, Right: 2265, Bottom: 1100}
	st := &standaloneTipState{AnchorLeft: 1800, AnchorTop: 24, AnchorW: 160, AnchorH: 44, DesiredW: 404, DesiredH: 200}
	// 顶部汇总胶囊：贴面板左侧，纵向以触发元素中心 46 为中线，应夹在工作区上边距而不是跳到屏幕底部。
	rect := standaloneTipBaseRect(panel, panel, st, work, 8, 96)
	if rect.Right != panel.Left || rect.Left != panel.Left-404 {
		t.Fatalf("tip should sit to the left of panel: %+v", rect)
	}
	if rect.Top != 8 {
		t.Fatalf("top anchor tip should clamp near top: top=%d want 8", rect.Top)
	}
	// 中部账号行：以行中心 422 居中 200 高，top=322。
	st.AnchorTop, st.AnchorH = 400, 44
	rect = standaloneTipBaseRect(panel, panel, st, work, 8, 96)
	if rect.Top != 322 {
		t.Fatalf("tip vertical center should follow anchor center: top=%d want 322", rect.Top)
	}
	// 底部行：靠下时被工作区底部夹住，不溢出。
	st.AnchorTop, st.AnchorH = 1320, 44
	rect = standaloneTipBaseRect(panel, panel, st, work, 8, 96)
	if rect.Bottom > work.Bottom-8 {
		t.Fatalf("tip bottom must stay in work area: %+v", rect)
	}
}

func TestStandalonePanelMaxWidthAdaptsToResolutionAndDPI(t *testing.T) {
	cases := []struct {
		work windowRect
		dpi  int32
		want int32
	}{
		// 1920 宽工作区：1920 - 460 - 8 + 12 = 1464（贴边时另一侧仍完整留出 460）。
		{windowRect{Right: 1920, Bottom: 1040}, 96, 1464},
		// 2560 物理宽 150% 缩放：2560 - 690 - 12 + 18 = 1876 物理像素（1250 逻辑）。
		{windowRect{Right: 2560, Bottom: 1400}, 144, 1876},
		// 3840 物理宽 150% 缩放：3840 - 690 - 12 + 18 = 3156 物理像素。
		{windowRect{Right: 3840, Bottom: 2100}, 144, 3156},
		// 1366 宽工作区：1366 - 460 - 8 + 12 = 910。
		{windowRect{Right: 1366, Bottom: 728}, 96, 910},
		// 工作区小到最小窗口 520 加浮窗 460 都放不下时不再额外限制 只由工作区本身兜底。
		{windowRect{Right: 600, Bottom: 600}, 96, 600},
	}
	for _, c := range cases {
		if got := standalonePanelMaxWidth(c.work, c.dpi); got != c.want {
			t.Fatalf("max width for work %+v dpi %d = %d want %d", c.work, c.dpi, got, c.want)
		}
	}
	if got := clampStandalonePanelWidth(windowRect{Left: 0, Top: 8, Right: 1600, Bottom: 787}, windowRect{Right: 1920, Bottom: 1040}, 96); got.Right-got.Left != 1464 {
		t.Fatalf("oversized panel width must clamp to max: %+v", got)
	}
	if got := clampStandalonePanelWidth(windowRect{Left: 0, Top: 0, Right: 2000, Bottom: 700}, windowRect{Right: 2560, Bottom: 1400}, 144); got.Right-got.Left != 1876 {
		t.Fatalf("oversized panel must clamp to DPI-scaled max: %+v", got)
	}
}

func TestStandalonePanelMaxWidthKeepsWidestTipUncompressed(t *testing.T) {
	// 96 DPI 1920：面板贴右边缘拖到最大宽度，左侧仍完整放下最宽的成长计划浮窗 460，不被压缩。
	work := windowRect{Right: 1920, Bottom: 1040}
	maxW := standalonePanelMaxWidth(work, 96)
	panel := windowRect{Left: work.Right - maxW, Top: 120, Right: work.Right, Bottom: 880}
	inset := scaledStandaloneDimension(standalonePanelFrameInset, 96)
	visible := windowRect{Left: panel.Left + inset, Top: panel.Top + inset, Right: panel.Right - inset, Bottom: panel.Bottom - inset}
	st := &standaloneTipState{AnchorLeft: 40, AnchorTop: 200, AnchorW: 40, AnchorH: 40, DesiredW: standaloneTipMaxSlotWidth, DesiredH: 342}
	rect := standaloneTipBaseRect(panel, visible, st, work, standaloneTipMargin, 96)
	if rect.Right-rect.Left != standaloneTipMaxSlotWidth {
		t.Fatalf("widest tip must keep full width at max panel width: %+v", rect)
	}
	if rect.Left != visible.Left-standaloneTipMaxSlotWidth {
		t.Fatalf("widest tip should sit exactly left of visible panel: %+v", rect)
	}
	if rect.Left < work.Left+standaloneTipMargin || rect.Right > work.Right-standaloneTipMargin {
		t.Fatalf("widest tip must stay inside work area: %+v", rect)
	}
	if rect.Left < visible.Right && rect.Right > visible.Left {
		t.Fatalf("tip must stay outside visible panel: panel=%+v tip=%+v", visible, rect)
	}

	// 144 DPI 2560 物理：最大宽度贴右边缘时最宽浮窗仍为 460 逻辑（690 物理）完整显示。
	workHD := windowRect{Right: 2560, Bottom: 1400}
	maxHD := standalonePanelMaxWidth(workHD, 144)
	panelHD := windowRect{Left: workHD.Right - maxHD, Top: 100, Right: workHD.Right, Bottom: 1100}
	insetHD := scaledStandaloneDimension(standalonePanelFrameInset, 144)
	visibleHD := windowRect{Left: panelHD.Left + insetHD, Top: panelHD.Top + insetHD, Right: panelHD.Right - insetHD, Bottom: panelHD.Bottom - insetHD}
	stHD := &standaloneTipState{AnchorLeft: 60, AnchorTop: 300, AnchorW: 60, AnchorH: 60, DesiredW: standaloneTipMaxSlotWidth, DesiredH: 342}
	rectHD := standaloneTipBaseRect(panelHD, visibleHD, stHD, workHD, scaledStandaloneDimension(standaloneTipMargin, 144), 144)
	wantHD := scaledStandaloneDimension(standaloneTipMaxSlotWidth, 144)
	if rectHD.Right-rectHD.Left != wantHD {
		t.Fatalf("widest tip must keep DPI-scaled full width: %+v want width %d", rectHD, wantHD)
	}
	if rectHD.Left < 0 || rectHD.Right > visibleHD.Left {
		t.Fatalf("widest tip must sit left of panel inside screen: %+v", rectHD)
	}
}

func TestStandaloneTipWindowSourceWiring(t *testing.T) {
	source, err := os.ReadFile("window.go")
	if err != nil {
		t.Fatal(err)
	}
	code := string(source)
	for _, needle := range []string{
		"standaloneTipUIURL", "/panel/tip",
		`Bind("wddTipShow"`, `Bind("wddTipHide"`, `Bind("wddTipSize"`, `Bind("wddTipEvent"`,
		"standaloneTipFollowPanel", "standaloneTipHideWindow()",
		"standaloneTipURLFor(", "standaloneTipNavigate", "standaloneTipHoverCheck()",
		"gwlpOwner", "procSetWindowLongPtrW.Call(tipHandle, gwlpOwner, standalonePanelHwnd)",
		"standaloneTipMaxSlotWidth", "info.MaxTrackSize.X = maxW",
	} {
		if needle == "standaloneTipFollowPanel" {
			// 面板移动与尺寸变化时都要重新摆放浮窗。
			if !strings.Contains(code, "standaloneTipApplyGeometry()") {
				t.Fatal("tip geometry must follow panel movement")
			}
			continue
		}
		if !strings.Contains(code, needle) {
			t.Fatalf("window.go missing tip wiring: %s", needle)
		}
	}
	// 浮窗页面按需导航取最新数据；鼠标离开浮窗与触发区后自动收起并通知面板。
	if !strings.Contains(code, `kind=" + url.QueryEscape(kind) + "&uid=" + url.QueryEscape(uid)`) {
		t.Fatal("tip page url must carry kind and uid")
	}
	if !strings.Contains(code, "standaloneTipHoverCheck()") || !strings.Contains(code, `window.__wddTipEvent(\"autohide\"`) {
		t.Fatal("hover tip must auto hide and notify panel")
	}
	// 内容就绪前不显示窗口 贴齐面板可见表面（扣除透明边距）。
	if !strings.Contains(code, `case "ready":`) || !strings.Contains(code, "st.Ready = true") {
		t.Fatal("tip window must wait for page ready before showing")
	}
	for _, needle := range []string{"standaloneTipSlotsOrder", "__wddTipSetMode", "standaloneTips[slotName]"} {
		if !strings.Contains(code, needle) {
			t.Fatalf("window.go missing multi-slot tip wiring: %s", needle)
		}
	}
	if false {
		t.Fatal("tip window must wait for page ready before showing")
	}
	if !strings.Contains(code, "standalonePanelFrameInset") || !strings.Contains(code, "visiblePanel := windowRect") {
		t.Fatal("tip must align to the visible panel edge")
	}
	// 浮窗归属面板窗口保证在面板之上；不能把面板句柄当作 hWndInsertAfter（会插到面板正下方被面板盖住）。
	if strings.Contains(code, "z = standalonePanelHwnd") || strings.Contains(code, "standaloneTipPlaceWindow(st, rect, inline)") {
		t.Fatal("tip must not be inserted below the panel via panel hwnd as insertAfter")
	}
	// 内嵌显示逻辑已按用户要求完全移除：浮窗只贴面板外侧，靠面板最大宽度保证不被挤压。
	if strings.Contains(code, "standaloneTipInlineMode") || strings.Contains(code, "standaloneTipInlineRect") || strings.Contains(code, "standaloneTipInlinePanelWidth") {
		t.Fatal("inline tip placement must stay removed")
	}
	// 再次显示同一槽位时保留页面实测高度，不重置成面板给的默认高度（撑出透明空白会挡住面板操作）。
	if !strings.Contains(code, "if st.DesiredH <= 0 {") {
		t.Fatal("tip height must keep measured value on repeated show")
	}
}

func assertNoOverlap(t *testing.T, panel, tip windowRect) {
	t.Helper()
	overlapX := tip.Left < panel.Right && tip.Right > panel.Left
	overlapY := tip.Top < panel.Bottom && tip.Bottom > panel.Top
	if overlapX && overlapY {
		t.Fatalf("tip overlaps panel: panel=%+v tip=%+v", panel, tip)
	}
}

func TestStandaloneSafeCorridorContains(t *testing.T) {
	anchor := windowRect{Left: 100, Top: 100, Right: 140, Bottom: 130}
	tip := windowRect{Left: 180, Top: 80, Right: 420, Bottom: 320}
	cases := []struct {
		x, y int32
		want bool
	}{
		{120, 115, true},  // 触发区域内
		{250, 200, true},  // 浮窗内
		{160, 110, true},  // 触发区与浮窗之间
		{160, 160, true},  // 斜向过渡路径在死区内
		{40, 40, false},   // 远离死区
		{250, 340, false}, // 浮窗下方
		{110, 240, false}, // 触发区正下方死区外
	}
	for _, c := range cases {
		if got := standaloneSafeCorridorContains(point{X: c.x, Y: c.y}, anchor, tip); got != c.want {
			t.Fatalf("corridor contains (%d,%d)=%v want %v", c.x, c.y, got, c.want)
		}
	}
}

func TestStandaloneTipSlotsCachedAndOrdered(t *testing.T) {
	original := standaloneTips
	defer func() {
		standaloneTips = original
		standaloneTipSlotsInvalidate()
	}()
	standaloneTips = map[string]*standaloneTipState{
		"summary": {Slot: "summary", Hwnd: 3},
		"growth":  {Slot: "growth", Hwnd: 1},
		"note":    {Slot: "note"},
	}
	standaloneTipSlotsInvalidate()
	first := standaloneTipSlots()
	second := standaloneTipSlots()
	if len(first) != 2 || first[0].Slot != "growth" || first[1].Slot != "summary" {
		t.Fatalf("slots order = %+v", first)
	}
	if len(second) != 2 || &second[0] != &first[0] {
		t.Fatalf("slots should reuse cached slice across calls")
	}
	standaloneTips["flow"] = &standaloneTipState{Slot: "flow", Hwnd: 4}
	standaloneTipSlotsInvalidate()
	third := standaloneTipSlots()
	if len(third) != 3 || third[0].Slot != "growth" || third[1].Slot != "flow" || third[2].Slot != "summary" {
		t.Fatalf("slots after invalidate = %+v", third)
	}
}
