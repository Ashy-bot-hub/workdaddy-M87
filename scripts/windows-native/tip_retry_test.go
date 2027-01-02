package main

import (
	"testing"
	"time"
)

func TestStandaloneTipLoadRetryBackoffAndCap(t *testing.T) {
	previousBase := standaloneTipBaseURL
	standaloneTipBaseURL = "http://127.0.0.1:1/panel/tip"
	defer func() { standaloneTipBaseURL = previousBase }()
	now := time.Now()
	var navigations []string
	st := &standaloneTipState{
		Slot:     "growth",
		Navigate: func(url string) { navigations = append(navigations, url) },
	}
	standaloneTipNavigateWith(st, "growth", "u1")
	if len(navigations) != 1 || !st.Loading || st.LoadStartedAt.IsZero() {
		t.Fatalf("首次导航应进入加载态并记录时间: nav=%d loading=%v started=%v", len(navigations), st.Loading, st.LoadStartedAt)
	}
	now = st.LoadStartedAt.Add(standaloneTipLoadRetryDelay - time.Millisecond)
	if standaloneTipNeedsLoadRetry(st, now) {
		t.Fatal("未到重试间隔不应重试")
	}
	now = st.LoadStartedAt.Add(standaloneTipLoadRetryDelay)
	if !standaloneTipNeedsLoadRetry(st, now) {
		t.Fatal("超过重试间隔且加载未完成应重试")
	}
	for i := 0; i < standaloneTipLoadMaxRetries; i++ {
		if !standaloneTipNeedsLoadRetry(st, now) {
			t.Fatalf("第 %d 次重试前应允许重试", i+1)
		}
		st.LoadRetries++
		standaloneTipNavigateWith(st, "growth", "u1")
		now = st.LoadStartedAt.Add(standaloneTipLoadRetryDelay)
	}
	if standaloneTipNeedsLoadRetry(st, now) {
		t.Fatal("达到重试上限后不应继续重试")
	}
	// 目标变化时重置重试计数并重新开始计时。
	st.LoadRetries = standaloneTipLoadMaxRetries
	standaloneTipNavigateWith(st, "growth", "u2")
	if st.LoadRetries != 0 {
		t.Fatalf("目标变化应重置重试次数，实际 %d", st.LoadRetries)
	}
	// 页面就绪后清空加载计时，不再触发重试。
	st.Loading = false
	st.Ready = true
	st.LoadStartedAt = time.Time{}
	if standaloneTipNeedsLoadRetry(st, now.Add(time.Hour)) {
		t.Fatal("已就绪的槽位不应触发加载重试")
	}
}

func TestStandaloneTipReadyClearsRetryWindow(t *testing.T) {
	st := &standaloneTipState{Slot: "note", Loaded: true, Loading: true, LoadStartedAt: time.Now().Add(-time.Minute), LoadRetries: 2}
	binding := standaloneTipEventBindingFor("note")
	previous := standaloneTips["note"]
	standaloneTips["note"] = st
	defer func() { standaloneTips["note"] = previous }()
	binding("ready", `{"kind":"","uid":""}`)
	if st.Loading || !st.Ready {
		t.Fatalf("ready 应结束加载并标记就绪: loading=%v ready=%v", st.Loading, st.Ready)
	}
	if st.LoadRetries != 0 || !st.LoadStartedAt.IsZero() {
		t.Fatalf("ready 应清空重试计数与计时: retries=%d started=%v", st.LoadRetries, st.LoadStartedAt)
	}
}
