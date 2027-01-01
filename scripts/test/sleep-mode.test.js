'use strict';

// 电脑休眠控制：三模式、空闲探测与会话结束后自动睡眠，抽取 daemon 休眠段在沙箱执行。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');
const daemonSource = fs.readFileSync(path.join(root, 'scripts', 'daemon.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const START = '// ===== 电脑休眠控制';
const END = '\nfunction startServer()';
const startIdx = daemonSource.indexOf(START);
const endIdx = daemonSource.indexOf(END, startIdx);
assert.ok(startIdx > 0 && endIdx > startIdx, '必须能定位电脑休眠控制源码段');
const sleepSource = daemonSource.slice(startIdx, endIdx);
const BASE_TIME = 1760000000000;
const IDLE_5MIN = 5 * 60 * 1000;
const plain = (value) => JSON.parse(JSON.stringify(value));

function makeHarness(options = {}) {
  const files = new Map();
  if (options.sleepFile !== undefined) files.set('sleep-mode.json', typeof options.sleepFile === 'string' ? options.sleepFile : JSON.stringify(options.sleepFile));
  const spawns = [], logs = [], killed = [], intervals = new Map(), timers = [], execCalls = [];
  let timerSeq = 0, now = options.now || BASE_TIME, mono = options.mono === undefined ? null : options.mono;
  const idleImpl = options.execFile || ((cmd, args) => ({ err: null, stdout: String(options.idleMs === undefined ? 0 : options.idleMs) }));
  const probe = options.sessionSyncBusy || (async () => true);
  const processObj = { pid: 4242, env: Object.assign({}, options.env || {}), kill: (pid, sig) => { killed.push({ pid, sig }); return true; } };
  if (options.hrtime) processObj.hrtime = { bigint: () => BigInt(Math.round(mono * 1e6)) };
  const sandbox = {
    IS_WIN: !!options.win, IS_LINUX: !!options.linux, DATA_DIR: '/fake/data', os: { tmpdir: () => '/tmp' }, path,
    fs: {
      existsSync: (p) => files.has(path.basename(String(p))),
      readFileSync: (p) => { const key = path.basename(String(p)); if (!files.has(key)) { const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err; } return files.get(key); },
      writeFileSync: (p, data) => { files.set(path.basename(String(p)), String(data)); },
    },
    process: processObj,
    spawn: (cmd, args, opts) => {
      const child = { pid: 9000 + spawns.length, spawnargs: [cmd].concat(Array.isArray(args) ? args : []), handlers: {}, on(event, fn) { child.handlers[event] = fn; return child; }, kill() { child.killed = true; } };
      spawns.push({ cmd, args: Array.isArray(args) ? args : [], opts: opts || {}, child });
      return child;
    },
    execFile: (cmd, args, opts, cb) => { execCalls.push({ cmd, args: Array.isArray(args) ? args : [], opts: opts || {} }); const out = idleImpl(cmd, args) || {}; cb(out.err || null, out.stdout === undefined ? '' : out.stdout, out.stderr || ''); },
    log: (line) => { logs.push(String(line)); }, sessionSyncBusy: (...args) => probe(...args),
    setInterval: (fn, ms) => { const id = { seq: ++timerSeq, fn, ms, cleared: false, unref() { this.unreffed = true; } }; intervals.set(id.seq, id); return id; },
    clearInterval: (id) => { if (!id) return; id.cleared = true; intervals.delete(id.seq); },
    setTimeout: (fn, ms) => { const handle = { seq: ++timerSeq, fn, ms, cleared: false, unref() { this.unreffed = true; } }; timers.push(handle); return handle; },
    clearTimeout: (handle) => { if (!handle) return; handle.cleared = true; },
    Date: { now: () => now },
  };
  vm.createContext(sandbox);
  vm.runInContext(sleepSource, sandbox, { filename: 'sleep-control.extracted.js' });
  return {
    sandbox, files, spawns, logs, killed, intervals, timers, execCalls,
    run: (code) => vm.runInContext(code, sandbox), tick: () => vm.runInContext('runSleepUntilDoneCheck()', sandbox),
    runTimers: async () => { const pending = timers.filter((t) => !t.cleared); timers.length = 0; for (const handle of pending) { handle.cleared = true; await handle.fn(); } },
    setNow: (value) => { now = value; }, getNow: () => now, setMono: (value) => { mono = value; }, getMono: () => mono,
    beat: () => vm.runInContext('sleepWakeBeat()', sandbox),
    setting: () => JSON.parse(files.get('sleep-mode.json')),
    sleepSpawns: () => spawns.filter((s) => s.cmd === 'rundll32.exe' || s.cmd === 'pmset' || s.cmd === 'systemctl'),
  };
}

test('休眠设置归一化：显示器休眠只在持续禁止休眠下生效', () => {
  const h = makeHarness(); const normalize = (input) => plain(h.sandbox.normalizeSleepSettings(input));
  assert.deepEqual(normalize({ mode: 'keep', displaySleep: true }), { mode: 'keep', displaySleep: true });
  assert.deepEqual(normalize({ mode: 'keep', displaySleep: 1 }), { mode: 'keep', displaySleep: true });
  assert.deepEqual(normalize({ mode: 'until-done', displaySleep: true }), { mode: 'until-done', displaySleep: false });
  assert.deepEqual(normalize({ mode: 'keep' }), { mode: 'keep', displaySleep: false });
  assert.deepEqual(normalize({ mode: 'bogus', displaySleep: true }), { mode: 'allow', displaySleep: false }); assert.deepEqual(normalize(null), { mode: 'allow', displaySleep: false });
});
test('三平台休眠模式切换：常驻防休眠进程与标志位', () => {
  const win = makeHarness({ win: true });
  assert.equal(win.sandbox.applySleepMode('keep', false), true); assert.equal(win.spawns[0].cmd, 'powershell');
  assert.ok(win.spawns[0].args.join(' ').includes('SetThreadExecutionState([uint32]2147483651)'), '显示器保持唤醒带 ES_DISPLAY_REQUIRED');
  const first = win.spawns[0].child;
  assert.equal(win.sandbox.applySleepMode('keep', true), true); assert.equal(first.killed, true, '切换显示器开关结束旧进程');
  assert.ok(win.spawns[1].args.join(' ').includes('SetThreadExecutionState([uint32]2147483649)'), '只保系统不休眠');
  const second = win.spawns[1].child;
  assert.equal(win.sandbox.applySleepMode('allow', false), true);
  assert.equal(second.killed, true); assert.equal(win.spawns.length, 2); assert.equal(win.intervals.size, 0);
  const linux = makeHarness({ linux: true }); linux.sandbox.applySleepMode('keep', false);
  assert.equal(linux.spawns[0].cmd, 'systemd-inhibit'); assert.equal(linux.spawns[0].args[0], '--what=sleep:idle'); assert.equal(linux.spawns[0].opts.detached, true);
  const lin = linux.spawns[0].child; linux.sandbox.applySleepMode('keep', true);
  assert.deepEqual(linux.killed[0], { pid: -lin.pid, sig: 'SIGTERM' }); assert.equal(linux.spawns[1].args[0], '--what=sleep');
  const mac = makeHarness(); mac.sandbox.applySleepMode('keep', false);
  assert.deepEqual(plain(mac.spawns[0].args), ['-d', '-i', '-s', '-m']); assert.deepEqual(plain(mac.spawns[1].args), ['-u', '-t', '300'], '显示器保持唤醒时启动防锁屏断言');
  assert.equal(mac.intervals.size, 1); const antiLock = mac.spawns[1].child; mac.sandbox.applySleepMode('keep', true);
  assert.equal(antiLock.killed, true); assert.equal(mac.intervals.size, 0);
  assert.deepEqual(plain(mac.spawns[mac.spawns.length - 1].args), ['-i', '-s', '-m']);
});
test('用户空闲时长：三平台探测与失败按无法确认处理', async () => {
  const win = makeHarness({ win: true, idleMs: 300000 });
  assert.equal(await win.run('getSystemIdleMs()'), 300000);
  const ps = win.execCalls[0].args.join(' '); assert.ok(win.execCalls[0].cmd === 'powershell' && ps.includes('GetLastInputInfo') && ps.includes('exit 3'));
  assert.equal(win.run("parseSystemIdleMs('WARNING: demo\\n300000\\n')"), 300000);
  const mac = makeHarness({ execFile: () => ({ err: null, stdout: '+-o IOHIDSystem\n  "HIDIdleTime" = 12500000000\n' }) });
  assert.equal(await mac.run('getSystemIdleMs()'), 12500, 'ioreg HIDIdleTime 为纳秒');
  const linuxMs = makeHarness({ linux: true, idleMs: 42000 }); assert.equal(await linuxMs.run('getSystemIdleMs()'), 42000);
  assert.ok(linuxMs.execCalls[0].args[1].includes('xprintidle') && linuxMs.execCalls[0].args[1].includes('org.gnome.ScreenSaver.GetSessionIdleTime'));
  const gnome = makeHarness({ linux: true, execFile: () => ({ err: null, stdout: 'method return\n   uint32 300\n' }) });
  assert.equal(await gnome.run('getSystemIdleMs()'), 300000, 'GNOME 返回秒');
  const broken = makeHarness({ win: true, execFile: () => ({ err: new Error('timeout'), stdout: '' }) });
  assert.equal(await broken.run('getSystemIdleMs()'), null); assert.equal(await broken.run('getSystemIdleMs()'), null);
  assert.equal(broken.logs.filter((line) => line.includes('用户空闲时长探测失败')).length, 1, '未恢复前不重复刷日志');
  assert.equal(await makeHarness({ win: true, idleMs: 'not-a-number' }).run('getSystemIdleMs()'), null);
});
test('会话结束自动睡眠：空闲满 5 分钟复核后非强制睡眠并落盘允许休眠', async () => {
  let idle = IDLE_5MIN - 1000;
  const h = makeHarness({ win: true, sessionSyncBusy: async () => false, execFile: () => ({ err: null, stdout: String(idle) }) });
  const base = h.getNow();
  assert.equal(h.sandbox.applySleepMode('until-done', false), true); assert.equal(h.intervals.size, 2, 'until-done 启动看门狗与唤醒检测心跳'); assert.equal(h.files.has('sleep-mode.json'), false);
  assert.equal(await h.tick(), 'waiting', '空闲未满 5 分钟不得睡眠');
  h.setNow(base + 1000); idle = IDLE_5MIN;
  assert.equal(await h.tick(), 'sleeping', '空闲满 5 分钟进入最终复核'); assert.equal(h.intervals.size, 2); assert.equal(h.timers.length, 1); assert.equal(h.sleepSpawns().length, 0, '复核通过前不得发起睡眠');
  await h.runTimers();
  assert.equal(h.intervals.size, 1, '等待校验期间保留唤醒检测心跳'); assert.deepEqual(h.setting(), { mode: 'allow', displaySleep: false }); assert.equal(h.spawns[0].child.killed, true);
  const sleep = h.sleepSpawns(); assert.equal(sleep.length, 1);
  assert.deepEqual(plain([sleep[0].cmd, sleep[0].args]), ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,0,0']], 'Windows 使用非强制睡眠参数');
  h.setNow(base + 1000 + 2 * 60 * 1000); await h.runTimers();
  assert.equal(h.intervals.size, 0, '校验成功后停止心跳'); assert.equal(h.run('sleepWatchPhase'), 'idle');
});
test('会话结束自动睡眠：会话恢复运行、用户操作或切换模式都会取消', async () => {
  let busy = true, idle = 0;
  const h = makeHarness({ win: true, sessionSyncBusy: async () => busy, execFile: () => ({ err: null, stdout: String(idle) }) });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  assert.equal(await h.tick(), 'busy'); assert.equal(h.execCalls.length, 0, '会话运行中不探测空闲');
  busy = false; idle = 2 * 60 * 1000;
  assert.equal(await h.tick(), 'waiting', '会话刚结束但用户 2 分钟前操作需继续等');
  idle = IDLE_5MIN + 5000; assert.equal(await h.tick(), 'sleeping');
  idle = 1000; await h.runTimers(); // 复核前用户移动鼠标
  assert.equal(h.sleepSpawns().length, 0, '复核发现新操作取消睡眠'); assert.equal(h.intervals.size, 2); assert.equal(h.files.has('sleep-mode.json'), false);
  idle = IDLE_5MIN; h.setNow(base + 60000); assert.equal(await h.tick(), 'sleeping');
  busy = true; await h.runTimers(); // 复核时会话重新运行
  assert.equal(h.sleepSpawns().length, 0); assert.equal(h.files.has('sleep-mode.json'), false);

  const sw = makeHarness({ win: true, sessionSyncBusy: async () => false, idleMs: IDLE_5MIN });
  sw.sandbox.applySleepMode('until-done', false);
  assert.equal(await sw.tick(), 'sleeping'); assert.equal(sw.timers.length, 1);
  sw.sandbox.applySleepMode('keep', false);
  assert.equal(sw.intervals.size, 0); assert.equal(sw.timers[0].cleared, true, '切换模式取消待执行复核');
  await sw.runTimers();
  assert.equal(sw.sleepSpawns().length, 0); assert.equal(sw.files.has('sleep-mode.json'), false); assert.equal(await sw.tick(), 'stopped');
});
test('会话结束自动睡眠：无法确认状态或空闲时保持唤醒，超过 10 分钟回退且不主动睡眠', async () => {
  const h = makeHarness({ win: true, sessionSyncBusy: async () => { throw new Error('无法确认会话状态'); }, idleMs: IDLE_5MIN });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  assert.equal(await h.tick(), 'unknown'); assert.equal(h.intervals.size, 2); assert.equal(h.files.has('sleep-mode.json'), false);
  h.setNow(base + 5 * 60 * 1000);
  assert.equal(await h.tick(), 'unknown'); assert.equal(h.sleepSpawns().length, 0);
  h.setNow(base + 10 * 60 * 1000);
  assert.equal(await h.tick(), 'allow'); assert.equal(h.intervals.size, 0); assert.equal(h.sleepSpawns().length, 0, '不得主动睡眠');
  assert.deepEqual(h.setting(), { mode: 'allow', displaySleep: false }); assert.equal(h.run('sleepLastChange.type'), 'fallback');

  const badIdle = makeHarness({ win: true, sessionSyncBusy: async () => false, execFile: () => ({ err: new Error('powershell 不可用'), stdout: '' }) });
  badIdle.sandbox.applySleepMode('until-done', false);
  assert.equal(await badIdle.tick(), 'unknown'); assert.equal(badIdle.timers.length, 0, '空闲无法确认时不安排睡眠');
  badIdle.setNow(BASE_TIME + 10 * 60 * 1000);
  assert.equal(await badIdle.tick(), 'allow'); assert.equal(badIdle.sleepSpawns().length, 0);
});
test('restoreSleepMode 归一化恢复，requestSystemSleep 三平台命令', () => {
  const h = makeHarness({ win: true, sleepFile: { mode: 'until-done', displaySleep: true }, sessionSyncBusy: async () => true });
  h.sandbox.restoreSleepMode();
  assert.ok(h.spawns[0].args.join(' ').includes('SetThreadExecutionState([uint32]2147483651)'), 'until-done 不继承 displaySleep');
  assert.deepEqual(h.setting(), { mode: 'until-done', displaySleep: false }); assert.equal(h.intervals.size, 2);
  const keep = makeHarness({ win: true, sleepFile: { mode: 'keep', displaySleep: true } }); keep.sandbox.restoreSleepMode();
  assert.ok(keep.spawns[0].args.join(' ').includes('SetThreadExecutionState([uint32]2147483649)')); assert.equal(keep.intervals.size, 0);
  for (const sleepFile of [{ mode: 'bogus', displaySleep: true }, '{bad json']) {
    const fallback = makeHarness({ win: true, sleepFile }); fallback.sandbox.restoreSleepMode();
    assert.equal(fallback.spawns.length, 0); assert.deepEqual(fallback.setting(), { mode: 'allow', displaySleep: false });
  }
  const empty = makeHarness({ win: true }); empty.sandbox.restoreSleepMode();
  assert.equal(empty.spawns.length, 0); assert.equal(empty.files.has('sleep-mode.json'), false);
  const win = makeHarness({ win: true }); assert.equal(win.sandbox.requestSystemSleep(), true);
  assert.deepEqual(plain([win.spawns[0].cmd, win.spawns[0].args]), ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,0,0']]);
  const linux = makeHarness({ linux: true }); linux.sandbox.requestSystemSleep();
  assert.deepEqual(plain([linux.spawns[0].cmd, linux.spawns[0].args]), ['systemctl', ['suspend']]);
  const mac = makeHarness(); mac.sandbox.requestSystemSleep();
  assert.deepEqual(plain([mac.spawns[0].cmd, mac.spawns[0].args]), ['pmset', ['sleepnow']]);
});
test('Windows 防休眠进程异常退出记录原因并自动重启一次', () => {
  const h = makeHarness({ win: true });
  h.sandbox.applySleepMode('keep', false); h.sandbox.writeSleepModeSetting('keep', false);
  const ps = h.spawns[0].args[h.spawns[0].args.length - 1];
  assert.ok(!/SetThreadExecutionState\(0x/.test(ps), '不得把十六进制字面量传给 uint 参数'); assert.ok(ps.includes("$ErrorActionPreference='Stop'") && ps.includes('exit 2'));
  h.spawns[0].child.handlers.exit(2);
  assert.ok(h.logs.some((line) => line.includes('保持唤醒进程异常退出 powershell code=2')));
  assert.equal(h.run('sleepKeepAwakeError'), 'powershell 异常退出 code=2'); assert.equal(h.timers.filter((t) => !t.cleared).length, 1, '异常退出后安排一次自动重启');
  h.runTimers();
  assert.equal(h.spawns.length, 2); assert.equal(h.run('sleepKeepAwakeError'), '', '重启成功后清除错误提示');
  h.spawns[1].child.handlers.exit(2);
  assert.equal(h.run('sleepKeepAwakeError'), 'powershell 异常退出 code=2'); assert.equal(h.timers.filter((t) => !t.cleared).length, 0, '自动重启只做一次');
});
test('自动睡眠唤醒校验：真正挂起则保留允许休眠，未生效则恢复监控冷却后重试', async () => {
  const ok = makeHarness({ win: true, sessionSyncBusy: async () => false, idleMs: IDLE_5MIN });
  const base = ok.getNow(); ok.sandbox.applySleepMode('until-done', false);
  assert.equal(await ok.tick(), 'sleeping'); await ok.runTimers();
  assert.equal(ok.sleepSpawns().length, 1); assert.equal(ok.run('sleepWatchPhase'), 'sleeping');
  ok.setNow(base + 2 * 60 * 1000); await ok.runTimers();
  assert.deepEqual(ok.setting(), { mode: 'allow', displaySleep: false });
  assert.equal(ok.run('sleepLastChange.type'), 'auto-sleep'); assert.equal(ok.run('sleepWatchPhase'), 'idle'); assert.equal(ok.intervals.size, 0);

  const fail = makeHarness({ win: true, sessionSyncBusy: async () => false, idleMs: IDLE_5MIN });
  const base2 = fail.getNow(); fail.sandbox.applySleepMode('until-done', false);
  assert.equal(await fail.tick(), 'sleeping'); await fail.runTimers();
  for (let sec = 1; sec <= 16; sec++) { fail.setNow(base2 + sec * 1000); fail.beat(); }
  await fail.runTimers();
  assert.deepEqual(fail.setting(), { mode: 'until-done', displaySleep: false }, '未生效时恢复会话结束后自动睡眠');
  assert.equal(fail.run('sleepLastChange.type'), 'sleep-failed'); assert.equal(fail.run('sleepWatchPhase'), 'cooldown');
  assert.equal(fail.intervals.size, 2); assert.equal(fail.spawns.length, 3);
  fail.setNow(base2 + 17000); assert.equal(await fail.tick(), 'cooldown', '冷却期内不重复请求睡眠');
  fail.setNow(base2 + 16000 + 60000 + 1000); assert.equal(await fail.tick(), 'sleeping'); await fail.runTimers();
  assert.equal(fail.sleepSpawns().length, 2); assert.deepEqual(fail.setting(), { mode: 'allow', displaySleep: false });
});
test('监控状态快照：阶段、倒计时与回退剩余', async () => {
  let busy = true, idle = 2 * 60 * 1000;
  const h = makeHarness({ win: true, sessionSyncBusy: async () => busy, execFile: () => ({ err: null, stdout: String(idle) }) });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  const snap = () => plain(h.run('sleepStatusSnapshot(Date.now())'));
  assert.equal(snap().phase, 'idle'); assert.equal(await h.tick(), 'busy'); assert.equal(snap().phase, 'busy'); assert.equal(snap().idleRemainingMs, null);
  busy = false; h.setNow(base + 1000); assert.equal(await h.tick(), 'waiting');
  assert.equal(snap().phase, 'ended-waiting'); assert.equal(snap().idleRemainingMs, 3 * 60 * 1000);
  h.setNow(base + 31000); assert.equal(snap().idleRemainingMs, 2 * 60 * 1000 + 30 * 1000, '按墙钟外推剩余等待');
  idle = IDLE_5MIN; h.setNow(base + 36000); assert.equal(await h.tick(), 'sleeping'); assert.equal(snap().phase, 'sleeping');
  const unknown = makeHarness({ win: true, sessionSyncBusy: async () => { throw new Error('无法确认会话状态'); }, idleMs: IDLE_5MIN });
  unknown.sandbox.applySleepMode('until-done', false); await unknown.tick();
  assert.equal(plain(unknown.run('sleepStatusSnapshot(Date.now())')).unknownRemainingMs, 10 * 60 * 1000);
});
test('休眠状态行：按 daemon 返回阶段渲染文字、显隐与告警样式', () => {
  const injectSource = fs.readFileSync(path.join(root, 'scripts', 'inject.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const s = injectSource.indexOf('function formatSleepRemain(ms) {'); const e = injectSource.indexOf('// 同步防休眠状态：三模式 radio', s);
  assert.ok(s > 0 && e > s, '必须能定位状态行渲染函数');
  const el = { textContent: '', style: {}, classList: { classes: {}, toggle(name, on) { this.classes[name] = !!on; } } };
  const sandbox = { pcPane: { querySelector: (sel) => (sel === '#wbs-sleep-status' ? el : null) }, wbsTranslateString: (t) => t, WBS_LANGUAGE: 'zh' };
  vm.createContext(sandbox); vm.runInContext(injectSource.slice(s, e), sandbox, { filename: 'sleep-status.extracted.js' });
  const render = (d) => { el.textContent = ''; el.style = {}; el.classList.classes = {}; sandbox.updateSleepStatus(d); return { text: el.textContent, shown: el.style.display !== 'none', warn: !!el.classList.classes['is-warn'] }; };
  const cases = [
    [{ mode: 'allow', pendingSleep: true, active: false, status: { phase: 'idle' } }, '条件已满足 正在进入睡眠', false],
    [{ mode: 'until-done', active: true, status: { phase: 'grace', graceRemainingMs: 130000 } }, '刚唤醒 暂缓自动睡眠 将在 2 分 10 秒 后恢复', false],
    [{ mode: 'until-done', active: true, status: { phase: 'grace', graceRemainingMs: 0 } }, '刚唤醒 暂缓自动睡眠', false],
    [{ mode: 'until-done', active: true, status: { phase: 'busy' } }, '监控中 会话运行中 保持唤醒', false],
    [{ mode: 'until-done', active: true, status: { phase: 'ended-waiting', idleRemainingMs: 130000 } }, '全部会话已结束 距自动睡眠还差 2 分 10 秒', false],
    [{ mode: 'until-done', active: true, status: { phase: 'ended-waiting', idleRemainingMs: 0 } }, '全部会话已结束 即将自动睡眠', false],
    [{ mode: 'until-done', active: true, status: { phase: 'unknown', unknownRemainingMs: 500000 } }, '无法确认会话状态或空闲 保持唤醒 将在 8 分 20 秒 后回退', false],
    [{ mode: 'until-done', active: true, status: { phase: 'cooldown', cooldownRemainingMs: 48000 } }, '自动睡眠未生效 保持唤醒 将在 48 秒 后重试', true],
    [{ mode: 'until-done', active: true, status: { phase: 'idle' } }, '监控中', false],
    [{ mode: 'until-done', active: false, keepAwakeError: null, status: { phase: 'idle' } }, '保持唤醒未生效 请重新选择模式', true],
    [{ mode: 'until-done', active: false, keepAwakeError: 'powershell 异常退出 code=2', status: { phase: 'idle' } }, '保持唤醒进程异常退出 请重新选择模式', true],
    [{ mode: 'keep', active: true, keepAwakeError: null, status: { phase: 'idle' } }, '', false],
    [{ mode: 'allow', active: false, status: { phase: 'idle' } }, '', false],
  ];
  for (const [data, text, warn] of cases) {
    const r = render(data); assert.equal(r.text, text); assert.equal(r.warn, warn);
    if (!text) assert.equal(r.shown, false, '正常生效或无状态时不占位');
  }
});
test('休眠界面文案在英文界面有译文', () => {
  const injectSource = fs.readFileSync(path.join(root, 'scripts', 'inject.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const start = injectSource.indexOf('var WBS_I18N_EN = {'); const end = injectSource.indexOf('function wbsIsBuiltinAutomation(', start);
  assert.ok(start > 0 && end > start, '必须能定位英文词典');
  const sandbox = { navigator: { language: 'en' }, RegExp, Math, String, Object, Array, console };
  vm.createContext(sandbox); vm.runInContext(injectSource.slice(start, end), sandbox);
  for (const text of ['不干预 由系统电源设置决定', '持续禁止睡眠', '全部会话已结束 距自动睡眠还差 2 分 10 秒', '无法确认会话状态或空闲 保持唤醒 将在 8 分 0 秒 后回退', '自动睡眠未生效 保持唤醒 将在 50 秒 后重试', '保持唤醒进程异常退出 请重新选择模式', '已自动睡眠 当前为允许电脑睡眠', '刚唤醒 暂缓自动睡眠 将在 2 分 10 秒 后恢复', '刚唤醒 暂缓自动睡眠']) {
    const en = sandbox.wbsTranslateString(text, 'en');
    assert.ok(!/[\u4e00-\u9fff]/.test(en), `英文界面不得残留中文：${text} → ${en}`); assert.notEqual(en, text, `必须配置英文译文：${text}`);
  }
});
test('until-done 唤醒宽限：刚恢复不探测不睡眠，到期后恢复正常判定', async () => {
  const h = makeHarness({ win: true, sessionSyncBusy: async () => true, idleMs: IDLE_5MIN });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  h.setNow(base + 10 * 60 * 1000); h.beat();
  const snap = () => plain(h.run('sleepStatusSnapshot(Date.now())'));
  assert.equal(snap().phase, 'grace'); assert.equal(snap().graceRemainingMs, 10 * 60 * 1000);
  assert.ok(h.logs.some((line) => line.includes('检测到系统刚从休眠恢复')));
  assert.equal(await h.tick(), 'grace'); assert.equal(h.sleepSpawns().length, 0);
  const calls = h.execCalls.length;
  h.setNow(base + 20 * 60 * 1000 - 1); assert.equal(await h.tick(), 'grace'); assert.equal(h.execCalls.length, calls, '宽限内不探测空闲');
  h.setNow(base + 20 * 60 * 1000); assert.equal(await h.tick(), 'busy'); assert.equal(snap().phase, 'busy');
});
test('until-done 唤醒检测：单调钟优先，回拨不误触发', async () => {
  const h = makeHarness({ win: true, hrtime: true, mono: 1000, sessionSyncBusy: async () => true });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  h.setNow(base + 10000); h.setMono(11000); h.beat();
  assert.equal(h.run('sleepWakeGraceRemainingMs(Date.now())'), 600000);
  h.setNow(base + 3600000); assert.equal(h.run('sleepWakeGraceRemainingMs(Date.now())'), 600000, '墙钟前跳不影响单调宽限');
  h.setMono(11000 + 600000); assert.equal(h.run('sleepWakeGraceRemainingMs(Date.now())'), 0);

  const rollback = makeHarness({ win: true, sessionSyncBusy: async () => true });
  const b2 = rollback.getNow(); rollback.sandbox.applySleepMode('until-done', false);
  rollback.setNow(b2 - 60000); rollback.beat();
  assert.equal(rollback.run('sleepWakeDetectedAt'), 0); assert.equal(rollback.run('sleepWakeGraceRemainingMs(Date.now())'), 0);
  assert.equal(await rollback.tick(), 'busy');

  const monoOnly = makeHarness({ win: true, hrtime: true, mono: 5000, sessionSyncBusy: async () => true });
  const b3 = monoOnly.getNow(); monoOnly.sandbox.applySleepMode('until-done', false);
  monoOnly.setNow(b3 + 1000); monoOnly.setMono(15000); monoOnly.beat();
  assert.equal(monoOnly.run('sleepWakeDetectedGapMs'), 10000, '墙钟正常而单调钟跳变也视为冻结');
});
test('自动睡眠校验：短休眠冻结证据判成功，不再恢复 until-done 二次睡眠', async () => {
  const h = makeHarness({ win: true, sessionSyncBusy: async () => false, idleMs: IDLE_5MIN });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  assert.equal(await h.tick(), 'sleeping'); await h.runTimers();
  assert.equal(h.sleepSpawns().length, 1); assert.equal(h.run('sleepWatchPhase'), 'sleeping');
  h.setNow(base + 500 + 5000); await h.runTimers(); // 请求后 5 秒被唤醒，未达 20 秒阈值
  assert.deepEqual(h.setting(), { mode: 'allow', displaySleep: false });
  assert.equal(h.run('sleepLastChange.type'), 'auto-sleep'); assert.equal(h.run('sleepWatchPhase'), 'idle');
  assert.equal(h.intervals.size, 0); assert.equal(h.sleepSpawns().length, 1, '不得二次请求睡眠');
});
test('restoreSleepMode 与 resetSleepWakeState 不残留唤醒宽限', async () => {
  const h = makeHarness({ win: true, sleepFile: { mode: 'until-done', displaySleep: false }, sessionSyncBusy: async () => true });
  h.sandbox.restoreSleepMode();
  assert.notEqual(plain(h.run('sleepStatusSnapshot(Date.now())')).phase, 'grace');
  assert.equal(await h.tick(), 'busy', '重启后首拍不因宽限跳过');
  h.run('sleepWakeGraceUntil = Date.now() + 600000'); h.run('sleepWakeGraceMonoUntil = 0');
  h.sandbox.resetSleepWakeState();
  assert.equal(h.run('sleepWakeGraceRemainingMs(Date.now())'), 0); assert.equal(h.run('sleepWakeDetectorTimer'), null);
});
test('唤醒检测：缺少 hrtime 时退化只看墙钟且不抛错', async () => {
  const h = makeHarness({ win: true, sessionSyncBusy: async () => true });
  assert.equal(h.run('sleepMonotonicMs()'), null);
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  h.setNow(base + 5000); h.beat();
  assert.equal(h.run('sleepWakeDetectedAt') > 0, true);
});

test('until-done 进入宽限时清空休眠前累计的未知与结束计时', async () => {
  const h = makeHarness({ win: true, sessionSyncBusy: async () => { throw new Error('unknown'); }, idleMs: IDLE_5MIN });
  const base = h.getNow(); h.sandbox.applySleepMode('until-done', false);
  assert.equal(await h.tick(), 'unknown');
  h.setNow(base + 9 * 60 * 1000); h.beat();
  assert.equal(await h.tick(), 'grace');
  assert.equal(h.run('sleepUntilDoneUnknownSince'), 0, '宽限期不沿用休眠前累计的未知时间');
  assert.equal(h.run('sleepUntilDoneEndedSince'), 0);
});
