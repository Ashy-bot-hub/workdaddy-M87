'use strict';

// 更新完成后旧面板不刷新：页面按 /panel/theme 的 daemon 版本自动 reload；
// 旧版页面不识别版本字段时，由守护进程识别孤儿主题轮询并重建原生启动器窗口。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
const {
  isStandalonePanelReferer,
  isStandalonePanelFetchHeaders,
  createStandalonePanelRecovery,
} = require('../standalone-window.js');
const { renderStandaloneApp, renderStandaloneTip } = require('../standalone-app.js');

const LAUNCHER = 'C:\\Apps\\WorkBabby\\WorkBabbyLauncher.exe';

function launcherRow(pid, exe) {
  return {
    ProcessId: pid,
    Name: path.win32.basename(exe || LAUNCHER),
    ExecutablePath: exe || LAUNCHER,
    CommandLine: '"' + (exe || LAUNCHER) + '"',
    ArgumentsSource: 'CommandLineToArgvW',
    Arguments: [exe || LAUNCHER],
    Owner: 'USER\\tester',
    OwnerIsCurrent: true,
  };
}

function queryResult(rows) {
  return { status: 0, stdout: JSON.stringify(rows), stderr: '' };
}

function makeQueryChild(result, options) {
  const hanging = !!(options && options.hang);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; };
  if (hanging) return child;
  process.nextTick(() => {
    if (result && result.error) {
      child.emit('error', result.error);
      return;
    }
    const stdout = String((result && result.stdout) || '');
    const stderr = String((result && result.stderr) || '');
    if (stdout) child.stdout.emit('data', stdout);
    if (stderr) child.stderr.emit('data', stderr);
    child.emit('close', result ? result.status : 0, null);
  });
  return child;
}

function makeRecovery(overrides) {
  const opts = overrides || {};
  const state = { pids: opts.pids || [4321], alive: new Set(opts.pids || [4321]), kills: [], spawns: [], queries: [], logs: [], timers: [], cleared: [] };
  const recovery = createStandalonePanelRecovery({
    platform: opts.platform || 'win32',
    appDir: 'C:\\Apps\\WorkBabby',
    profileId: 'workbuddy-cn',
    resolveLauncher: () => opts.launcher === undefined ? LAUNCHER : opts.launcher,
    existsSync: () => opts.launcherExists !== false,
    log: (message) => state.logs.push(message),
    queryTimeoutMs: opts.queryTimeoutMs || 1000,
    spawn: (file, args, spawnOptions) => {
      if (file === 'powershell') {
        state.queries.push({ file, args, options: spawnOptions });
        const result = opts.queryResult || queryResult((opts.rows || []).concat(state.pids.map((pid) => launcherRow(pid))));
        return makeQueryChild(result, { hang: opts.hangQuery });
      }
      state.spawns.push({ file, args, options: spawnOptions });
      return { unref() {} };
    },
    kill: (pid, signal) => {
      state.kills.push([pid, signal]);
      if (signal === 0) {
        if (!state.alive.has(pid)) {
          const error = new Error('no such process');
          error.code = 'ESRCH';
          throw error;
        }
        return;
      }
      if (opts.killFails) return;
      state.alive.delete(pid);
    },
    setTimeout: (fn, ms) => {
      const entry = { fn, ms, cleared: false, unref() {} };
      state.timers.push(entry);
      return entry;
    },
    clearTimeout: (entry) => {
      entry.cleared = true;
      state.cleared.push(entry);
    },
    sleep: () => Promise.resolve(),
    delayMs: 1200,
    waitStepMs: 10,
    waitLimitMs: 50,
  });
  return { recovery, state };
}

const PANEL_FETCH_HEADERS = { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' };

test('页面轮询请求识别：浏览器 fetch 带 Sec-Fetch 头，原生标题栏轮询不带', () => {
  assert.equal(isStandalonePanelFetchHeaders(PANEL_FETCH_HEADERS), true);
  assert.equal(isStandalonePanelFetchHeaders({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'empty' }), false);
  assert.equal(isStandalonePanelFetchHeaders({ 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'document' }), false);
  assert.equal(isStandalonePanelFetchHeaders({}), false);
  assert.equal(isStandalonePanelFetchHeaders(undefined), false);
  assert.equal(isStandalonePanelFetchHeaders(Object.assign({ referer: 'http://127.0.0.1:47832/api/status' }, PANEL_FETCH_HEADERS)), false);
  assert.equal(isStandalonePanelFetchHeaders(Object.assign({ referer: 'http://127.0.0.1:47832/panel?ticket=abc' }, PANEL_FETCH_HEADERS)), true);
  assert.equal(isStandalonePanelReferer('http://127.0.0.1:47832/panel?ticket=abc'), true);
  assert.equal(isStandalonePanelReferer('http://127.0.0.1:47832/panel/theme'), false);
});

test('孤儿主题轮询触发原生启动器重建：按精确路径校验后结束旧进程并拉起新窗口', async () => {
  const { recovery, state } = makeRecovery();
  assert.equal(recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), true);
  assert.equal(state.timers.length, 1);
  assert.equal(state.timers[0].ms, 1200);
  assert.equal(recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), false, '同一时间只排一个自愈任务');
  state.timers[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.kills.filter((item) => item[1] === 'SIGTERM'), [[4321, 'SIGTERM']]);
  assert.equal(state.spawns.length, 1);
  assert.equal(state.spawns[0].file, LAUNCHER);
  assert.deepEqual(state.spawns[0].args, []);
  assert.equal(state.spawns[0].options.detached, true);
  assert.equal(state.spawns[0].options.stdio, 'ignore');
  assert.ok(state.logs.some((line) => line.includes('重启原生启动器')));
  assert.ok(state.logs.some((line) => line.includes('已重新拉起原生启动器')));
  assert.equal(recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), false, '只尝试一次');
});

test('新面板已加载或请求不是页面轮询时不触发重建', async () => {
  const a = makeRecovery();
  a.recovery.markDocumentServed();
  assert.equal(a.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), false);
  assert.equal(a.state.timers.length, 0);

  const b = makeRecovery();
  assert.equal(b.recovery.scheduleIfOrphan({ headers: {} }), false, '原生标题栏轮询不触发');
  assert.equal(b.recovery.scheduleIfOrphan({ header: PANEL_FETCH_HEADERS }), false);

  const c = makeRecovery();
  c.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS });
  c.recovery.markDocumentServed();
  assert.equal(c.state.cleared.length, 1, '页面加载后取消挂起的自愈任务');
  assert.equal(await c.recovery.recoverNow(), false);
  assert.equal(c.state.kills.length, 0);
  assert.equal(c.state.spawns.length, 0);
});

test('非 Windows、缺少启动器或没有运行中的原生启动器时不结束进程不拉起', async () => {
  const linux = makeRecovery({ platform: 'linux' });
  assert.equal(linux.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), false);
  assert.equal(await linux.recovery.recoverNow(), false);
  assert.equal(linux.state.kills.length, 0);

  const missing = makeRecovery({ launcherExists: false });
  assert.equal(missing.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), true);
  assert.equal(await missing.recovery.recoverNow(), false);
  assert.equal(missing.state.spawns.length, 0);

  const none = makeRecovery({ pids: [] });
  assert.equal(none.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS }), true);
  assert.equal(await none.recovery.recoverNow(), false);
  assert.equal(none.state.kills.length, 0);
  assert.equal(none.state.spawns.length, 0);
});

test('进程查询失败或只枚举到其它可执行文件时不误杀', async () => {
  const failed = makeRecovery({ pids: [4321], queryResult: { status: 1, stdout: '', stderr: 'CIM failed' } });
  failed.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS });
  assert.equal(await failed.recovery.recoverNow(), false);
  assert.equal(failed.state.kills.length, 0);
  assert.equal(failed.state.spawns.length, 0);

  const foreign = makeRecovery({ pids: [], rows: [launcherRow(9999, 'C:\\Other\\WorkBabbyLauncher.exe')] });
  foreign.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS });
  assert.equal(await foreign.recovery.recoverNow(), false);
  assert.equal(foreign.state.kills.length, 0);
  assert.equal(foreign.state.spawns.length, 0);
});

test('异步进程枚举经 spawn 调用且超时或启动错误时不阻塞事件循环不误杀', async () => {
  const direct = makeRecovery();
  assert.equal(await direct.recovery.recoverNow(), true);
  assert.equal(direct.state.queries.length, 1);
  assert.equal(direct.state.queries[0].file, 'powershell');
  assert.equal(direct.state.queries[0].options.stdio[1], 'pipe');
  assert.equal(direct.state.queries[0].options.timeout, 1000, '查询超时由 spawn 选项传入');

  const timedOut = makeRecovery({ pids: [4321], hangQuery: true, queryTimeoutMs: 10 });
  assert.equal(await timedOut.recovery.recoverNow(), false);
  assert.equal(timedOut.state.kills.length, 0);
  assert.equal(timedOut.state.spawns.length, 0);
  assert.equal(timedOut.state.queries.length, 1);

  const errored = makeRecovery({ pids: [4321], queryResult: { status: null, error: new Error('spawn powershell ENOENT') } });
  assert.equal(await errored.recovery.recoverNow(), false);
  assert.equal(errored.state.kills.length, 0);
  assert.equal(errored.state.spawns.length, 0);
  assert.ok(errored.state.logs.some((line) => line.includes('无法确认原生启动器进程')));
});

test('默认实现不再调用 spawnSync 同步枚举进程', () => {
  const source = fs.readFileSync(path.join(ROOT, 'standalone-window.js'), 'utf8');
  assert.ok(!/spawnSync\s*\(/.test(source), '默认路径不得同步调用 spawnSync');
  assert.ok(!/require\(['"]child_process['"]\)[\s\S]{0,120}spawnSync/.test(source));
});

test('旧启动器未能结束时不拉起新窗口 避免双实例', async () => {
  const stuck = makeRecovery({ pids: [4321], killFails: true });
  stuck.recovery.scheduleIfOrphan({ headers: PANEL_FETCH_HEADERS });
  assert.equal(await stuck.recovery.recoverNow(), false);
  assert.equal(stuck.state.spawns.length, 0);
  assert.ok(stuck.state.logs.some((line) => line.includes('旧原生启动器未能结束')));
});

test('页面壳内嵌版本并在主题轮询发现版本变化时 reload', () => {
  const html = renderStandaloneApp({ script: 'window.__marker = 1;', appName: 'WorkBabby', version: '5.2.0.26', profileName: 'WorkBuddy' });
  assert.ok(html.includes('var WDD_PANEL_VERSION = "5.2.0.26";'));
  assert.ok(html.includes("String(p.version).replace(/^v/i, '') !== String(WDD_PANEL_VERSION).replace(/^v/i, '')"));
  assert.ok(html.includes('location.reload()'));
  const tip = renderStandaloneTip({ appName: 'WorkBabby', version: '5.2.0.26', kind: 'growth', uid: 'u1' });
  assert.ok(tip.includes('var WDD_PANEL_VERSION = "5.2.0.26";'));
  assert.ok(tip.includes('location.reload()'));
});

test('面板更新成功且页面仍是旧版本脚本时调度刷新；新版本页面不循环刷新', () => {
  const inject = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const start = inject.indexOf('// 更新成功后，如果当前页面还是旧版本脚本');
  const end = inject.indexOf('// 单一渲染入口', start);
  assert.ok(start > 0 && end > start, '刷新辅助函数必须存在');
  const src = inject.slice(start, end);
  const location = { reloads: 0, reload() { this.reloads += 1; } };
  const timers = [];
  const sandbox = {
    WBS_VERSION: '5.2.0.25',
    location,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.updatePanelVersionMismatch = updatePanelVersionMismatch; this.scheduleUpdatePanelReload = scheduleUpdatePanelReload;', sandbox);
  assert.equal(sandbox.updatePanelVersionMismatch({ version: '5.2.0.26' }, '5.2.0.26'), true);
  assert.equal(sandbox.updatePanelVersionMismatch({ version: '5.2.0.25' }, '5.2.0.25'), false);
  sandbox.scheduleUpdatePanelReload();
  sandbox.scheduleUpdatePanelReload();
  assert.equal(timers.length, 1, '只调度一次刷新');
  assert.equal(timers[0].ms, 1500);
  timers[0].fn();
  assert.equal(location.reloads, 1);

  const placeholder = { WBS_VERSION: '__WBS_VERSION__', location, setTimeout() { return 1; } };
  vm.createContext(placeholder);
  vm.runInContext(src + '\nthis.updatePanelVersionMismatch = updatePanelVersionMismatch;', placeholder);
  assert.equal(placeholder.updatePanelVersionMismatch({ version: '5.2.0.26' }, '5.2.0.26'), false);

  assert.ok(inject.includes('if (updatePanelVersionMismatch(d, ver)) scheduleUpdatePanelReload();'), '成功分支必须接入刷新');
});

test('守护进程主题接口返回版本并接入孤儿轮询自愈与文档标记', () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'daemon.js'), 'utf8');
  assert.ok(daemon.includes("const { createStandalonePanelRecovery } = require('./standalone-window.js');"));
  assert.ok(daemon.includes('const standalonePanelRecovery = createStandalonePanelRecovery({'));
  assert.ok(daemon.includes('appDir: WORKBABBY_DIR_WIN,'));
  assert.ok(daemon.includes('profileId: PROFILE.id,'));
  assert.ok(daemon.includes("standalonePanelRecovery.scheduleIfOrphan({ headers: req.headers });"));
  assert.ok(daemon.includes('return json(res, 200, { ok: true, version: DAEMON_VERSION, buildId: DAEMON_BUILD_ID, ...standaloneThemePayload() });'));
  assert.ok(daemon.includes('standalonePanelRecovery.markDocumentServed();'));
  const tipCall = daemon.slice(daemon.indexOf('renderStandaloneTip({'), daemon.indexOf('renderStandaloneTip({') + 400);
  assert.ok(tipCall.includes('version: DAEMON_VERSION,') && tipCall.includes('buildId: DAEMON_BUILD_ID,'), '浮窗页面也要带版本号与构建号');
});
