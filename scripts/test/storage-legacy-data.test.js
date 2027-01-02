'use strict';

// 品牌改名后保留的旧版数据目录：分类统计、安全校验、回收站清理、面板行与路由。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const storageUsage = require('../storage-usage.js');
const dataDirMigration = require('../data-dir-migration.js');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const injectSource = read('scripts/inject.js'), daemonSource = read('scripts/daemon.js');
const MB = 1024 * 1024, NOW_UI = 1764554400000, WB = { id: 'workbuddy-cn', kind: 'workbuddy' };
const plain = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));

function tempDir(t, prefix = 'workbabby-legacy-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return dir;
}
function touch(file, bytes = 0) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 1));
}
function linkDir(target, link) {
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); return true; } catch (_) { return false; }
}
const markerOf = (current) => path.join(current, '.migrated-from-workdaddy.json');

test('legacyDataDir 分类：迁移标记加真实旧目录才支持，链接与不安全路径拒绝', async (t) => {
  const appSupport = tempDir(t, 'wbs-legacy-app-');
  const legacy = path.join(appSupport, 'WorkDaddy'), current = path.join(appSupport, 'WorkBabby');
  fs.mkdirSync(current, { recursive: true });
  touch(path.join(legacy, 'shared-pool-backup', 'big.bin'), 300);
  touch(path.join(legacy, 'accounts', 'u1.info'), 20);
  touch(path.join(current, 'fresh.json'), 5);
  const without = storageUsage.createStorageUsageService({ dataDir: current, profile: WB, platform: 'win32', sharedDataDir: current });
  await without.refresh();
  assert.equal('legacyDataDir' in plain(without.getOverview()).categories, false, '未传 appSupport 不出现分类');
  const base = { dataDir: current, profile: WB, platform: 'win32', sharedDataDir: current, appSupport };
  const noMarker = storageUsage.createStorageUsageService(base);
  await noMarker.refresh();
  const noMarkerOverview = plain(noMarker.getOverview());
  assert.equal('legacyDataDir' in noMarkerOverview.categories, false, '没有旧版数据目录时分类完全不出现');
  assert.equal(noMarkerOverview.cleanableBytes, 0);
  // 5.2.0.26 旧格式标记（mode merge + source，无 legacyRoot/keptLegacy）同样识别
  fs.writeFileSync(markerOf(current), JSON.stringify({ migratedAt: '2026-01-01T00:00:00.000Z', mode: 'merge', source: legacy, copied: 10, skipped: 1 }));
  fs.rmSync(path.join(current, 'storage-usage-cache.json'), { force: true });
  const service = storageUsage.createStorageUsageService(base);
  const coldFirst = plain(service.getOverview());
  assert.equal(coldFirst.refreshing, true, '冷启动主分类照常刷新');
  assert.equal(coldFirst.categories.legacyDataDir.scanning, true, '等待主分类时旧版行显示计算中而不是 0 字节');
  assert.equal(coldFirst.categories.legacyDataDir.bytes, 0);
  await service.refresh();
  const first = plain(service.getOverview());
  assert.equal(first.refreshing, false, '旧版数据目录后台测量不阻塞主存储占用的 refreshing 状态');
  const pending = first.categories.legacyDataDir;
  assert.equal(pending.supported, true);
  assert.equal(pending.path, legacy);
  assert.equal(pending.scanning, true, '首次存在时按需后台测量');
  assert.equal(pending.bytes, 0, '未测量完成前不把旧目录体积混入主统计');
  await service.refresh('legacyDataDir');
  const overview = plain(service.getOverview());
  const category = overview.categories.legacyDataDir;
  assert.equal(category.supported, true);
  assert.equal(category.path, legacy);
  assert.equal(category.scanning, false);
  assert.equal(category.bytes, 320);
  assert.equal(category.files, 2);
  assert.equal(category.cleanableBytes, 320);
  assert.equal(category.cleanableCount, 1);
  assert.ok(overview.cleanableBytes >= 320, '测量完成后旧版数据目录计入可清理合计');
  const preview = plain(await service.previewLegacyDataCleanup());
  assert.deepEqual([preview.supported, preview.bytes, preview.files, preview.path], [true, 320, 2, legacy]);
  // 路径安全检查
  fs.writeFileSync(markerOf(current), JSON.stringify({ mode: 'merge', source: path.join(appSupport, 'OtherDir'), keptLegacy: true }));
  assert.equal(storageUsage.inspectLegacyDataDir({ appSupport, dataDir: current }).reason, 'unsafe-path');
  fs.writeFileSync(markerOf(current), JSON.stringify({ mode: 'merge', source: legacy }));
  assert.equal(storageUsage.inspectLegacyDataDir({ appSupport, dataDir: legacy }).supported, false, '旧目录等于当前数据目录拒绝');
  assert.equal(storageUsage.inspectLegacyDataDir({ appSupport, dataDir: path.join(legacy, 'accounts') }).supported, false, '当前数据目录在旧目录内拒绝');
  assert.equal(storageUsage.inspectLegacyDataDir({ appSupport, dataDir: appSupport }).supported, false, '旧目录在当前数据目录内拒绝');
  // 旧路径是兼容链接时不算可清理副本
  const linkSupport = tempDir(t, 'wbs-legacy-link-');
  const linkLegacy = path.join(linkSupport, 'WorkDaddy'), linkCurrent = path.join(linkSupport, 'WorkBabby');
  touch(path.join(linkCurrent, 'x.json'), 1);
  fs.writeFileSync(markerOf(linkCurrent), JSON.stringify({ mode: 'merge', source: linkLegacy }));
  assert.equal(linkDir(linkCurrent, linkLegacy), true);
  const linkInspect = storageUsage.inspectLegacyDataDir({ appSupport: linkSupport, dataDir: linkCurrent });
  assert.equal(linkInspect.supported, false, '链接不算旧目录副本');
  assert.equal(linkInspect.reason, 'legacy-not-directory');
  const movedAway = tempDir(t, 'wbs-legacy-missing-');
  touch(path.join(movedAway, 'WorkBabby', 'x.json'), 1);
  fs.writeFileSync(markerOf(path.join(movedAway, 'WorkBabby')), JSON.stringify({ mode: 'merge', source: path.join(movedAway, 'WorkDaddy') }));
  assert.equal(storageUsage.inspectLegacyDataDir({ appSupport: movedAway, dataDir: path.join(movedAway, 'WorkBabby') }).supported, false);
});

test('legacyDataDir 清理：注入回收站移走旧目录并更新标记，分类隐藏且记录摘要', async (t) => {
  const appSupport = tempDir(t, 'wbs-legacy-clean-');
  const legacy = path.join(appSupport, 'WorkDaddy'), current = path.join(appSupport, 'WorkBabby');
  fs.mkdirSync(current, { recursive: true });
  touch(path.join(legacy, 'shared-pool-backup', 'quarantine', 'a.bin'), 400);
  touch(path.join(legacy, 'accounts', 'u1.info'), 20);
  const markerFile = markerOf(current);
  fs.writeFileSync(markerFile, JSON.stringify({ migratedAt: '2026-01-01T00:00:00.000Z', mode: 'merge', source: legacy, keptLegacy: true, copied: 100, skipped: 2 }));
  const trashCalls = [];
  const service = storageUsage.createStorageUsageService({
    dataDir: current, profile: WB, platform: 'win32', sharedDataDir: current, appSupport, now: () => NOW_UI,
    moveToTrash: (target) => { trashCalls.push(target); fs.rmSync(target, { recursive: true, force: true }); },
  });
  await service.refresh();
  await service.refresh('legacyDataDir');
  assert.equal(plain(service.getOverview()).categories.legacyDataDir.bytes, 420);
  const result = plain(await service.runLegacyDataCleanup());
  assert.deepEqual([result.ok, result.removed, result.removedBytes, result.markerUpdated], [true, 1, 420, true]);
  assert.deepEqual(trashCalls, [legacy]);
  assert.equal(fs.existsSync(legacy), false, '旧目录移入回收站');
  const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
  assert.ok(marker.legacyCleanedAt);
  assert.equal(marker.keptLegacy, false);
  assert.equal(marker.source, undefined);
  assert.equal(marker.legacyRoot, undefined);
  assert.equal(marker.mode, 'merge');
  assert.equal(marker.migratedAt, '2026-01-01T00:00:00.000Z');
  const after = plain(service.getOverview());
  assert.equal('legacyDataDir' in after.categories, false, '清理后旧版数据目录行不再出现');
  assert.equal(after.cleanableBytes, 0);
  const savedCleanup = JSON.parse(fs.readFileSync(path.join(current, 'storage-cleanup-state.json'), 'utf8')).legacyDataDir;
  assert.deepEqual([savedCleanup.at, savedCleanup.removedBytes, savedCleanup.removed], [NOW_UI, 420, 1]);
  const restarted = storageUsage.createStorageUsageService({ dataDir: current, profile: WB, platform: 'win32', sharedDataDir: current, appSupport });
  assert.equal('legacyDataDir' in plain(restarted.getOverview()).categories, false, '重启后清理摘要仍保留且分类保持隐藏');
});

test('legacyDataDir 清理失败保留原状：回收站失败、旧程序运行与不安全路径均拒绝', async (t) => {
  const appSupport = tempDir(t, 'wbs-legacy-fail-');
  const legacy = path.join(appSupport, 'WorkDaddy'), current = path.join(appSupport, 'WorkBabby');
  fs.mkdirSync(current, { recursive: true });
  touch(path.join(legacy, 'accounts', 'u1.info'), 30);
  const markerFile = markerOf(current);
  const originalMarker = { migratedAt: '2026-01-01T00:00:00.000Z', mode: 'merge', source: legacy, keptLegacy: true, copied: 1, skipped: 0 };
  fs.writeFileSync(markerFile, JSON.stringify(originalMarker));
  const base = { dataDir: current, profile: WB, platform: 'win32', sharedDataDir: current, appSupport };
  const service = storageUsage.createStorageUsageService({ ...base, moveToTrash: () => { throw new Error('trash-failed'); } });
  const failed = plain(await service.runLegacyDataCleanup());
  assert.deepEqual([failed.ok, failed.removed, failed.error], [false, 0, '移入回收站失败 请重试']);
  assert.equal(fs.existsSync(path.join(legacy, 'accounts', 'u1.info')), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(markerFile, 'utf8')), originalMarker);
  const notMoved = plain(await storageUsage.runLegacyDataCleanup({ ...base, moveToTrash: () => {} }));
  assert.equal(notMoved.ok, false);
  assert.equal(fs.existsSync(legacy), true, '注入实现未真正移走也视为失败');
  const unsupportedPlatform = plain(await storageUsage.runLegacyDataCleanup({ ...base, platform: 'aix' }));
  assert.deepEqual([unsupportedPlatform.ok, unsupportedPlatform.reason], [false, 'trash-failed'], '没有回收站实现时拒绝且不永久删除');
  assert.equal(fs.existsSync(path.join(legacy, 'accounts', 'u1.info')), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(markerFile, 'utf8')), originalMarker);
  fs.writeFileSync(path.join(legacy, '.daemon.lock'), JSON.stringify({ pid: process.pid }));
  const daemonRunning = plain(await storageUsage.runLegacyDataCleanup({ ...base, moveToTrash: () => { throw new Error('should-not-run'); } }));
  assert.deepEqual([daemonRunning.ok, daemonRunning.reason], [false, 'legacy-daemon-running']);
  assert.equal(fs.existsSync(legacy), true);
  let trashCalls = 0;
  const spy = () => { trashCalls += 1; };
  assert.equal(plain(await storageUsage.runLegacyDataCleanup({ appSupport, dataDir: legacy, moveToTrash: spy })).ok, false);
  assert.equal(plain(await storageUsage.runLegacyDataCleanup({ appSupport, dataDir: appSupport, moveToTrash: spy })).ok, false);
  const linkSupport = tempDir(t, 'wbs-legacy-fail-link-');
  const linkLegacy = path.join(linkSupport, 'WorkDaddy'), linkCurrent = path.join(linkSupport, 'WorkBabby');
  fs.mkdirSync(linkCurrent, { recursive: true });
  fs.writeFileSync(markerOf(linkCurrent), JSON.stringify({ mode: 'merge', source: linkLegacy }));
  assert.equal(linkDir(linkCurrent, linkLegacy), true);
  assert.equal(plain(await storageUsage.runLegacyDataCleanup({ appSupport: linkSupport, dataDir: linkCurrent, moveToTrash: spy })).ok, false);
  fs.writeFileSync(markerOf(linkCurrent), JSON.stringify({ mode: 'merge', source: path.join(linkSupport, 'Other') }));
  fs.mkdirSync(path.join(linkSupport, 'Other'), { recursive: true });
  assert.equal(plain(await storageUsage.runLegacyDataCleanup({ appSupport: linkSupport, dataDir: linkCurrent, moveToTrash: spy })).ok, false);
  assert.equal(trashCalls, 0);
  assert.equal(dataDirMigration.readMarker(linkCurrent).mode, 'merge', '拒绝清理时不改标记');
});

function uiEl() {
  return { textContent: '', innerHTML: '', className: '', disabled: false, style: {}, handlers: {}, children: [], addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); }, removeEventListener() {}, click() { for (const fn of this.handlers.click || []) fn({ stopPropagation() {}, target: this }); }, focus() {}, appendChild(node) { this.children.push(node); return node; }, remove() {} };
}
function overviewFixture(legacyDataDir) {
  const zero = { scanning: false, updatedAt: NOW_UI, error: null };
  return {
    ok: true, profile: { id: 'workbuddy-cn', kind: 'workbuddy' }, updatedAt: NOW_UI, refreshing: false, cleanableBytes: 0,
    disk: { totalBytes: 100 * MB, freeBytes: 40 * MB },
    categories: {
      clientTemp: { supported: true, scanning: false, updatedAt: NOW_UI, pending: false, bytes: 0, cleanableBytes: 0, cleanableCount: 0, cleanableItems: [], lastResult: null, retentionDays: 7, files: 0, error: null },
      logs: { bytes: 0, files: 0, cleanableBytes: 0, cleanableCount: 0, ...zero },
      backups: { bytes: 0, files: 0, cleanableBytes: 0, cleanableCount: 0, ...zero },
      clientData: { bytes: 0, files: 0, transcripts: { bytes: 0, files: 0 }, ancillary: { bytes: 0, files: 0 }, readOnly: true, ...zero },
      ...(legacyDataDir === undefined ? {} : { legacyDataDir: { ...zero, ...legacyDataDir } }),
    },
  };
}
function uiHarness(onApi) {
  const ids = ['wbs-storage-card', 'wbs-storage-refresh', 'wbs-storage-total', 'wbs-storage-breakdown', 'wbs-storage-bar', 'wbs-storage-seg-temp', 'wbs-storage-seg-logs', 'wbs-storage-seg-backups', 'wbs-storage-seg-client', 'wbs-storage-status', 'wbs-storage-client-data', 'wbs-storage-client-status', 'wbs-storage-client-detail', 'wbs-storage-client-val', 'wbs-storage-client-retry', 'wbs-storage-goto-sessions'];
  const elements = {}, rows = {};
  for (const id of ids) elements[id] = uiEl();
  for (const kind of ['temp', 'logs', 'backups']) {
    const row = rows[kind] = { row: uiEl(), sub: uiEl(), val: uiEl(), retry: uiEl(), clean: uiEl() };
    row.retry.style.display = 'none'; row.clean.disabled = true;
    for (const key of ['row', 'sub', 'val', 'clean', 'retry']) elements[`wbs-storage-row-${kind}-${key}`] = row[key];
  }
  const legacyRow = rows['legacy-data'] = { row: uiEl(), sub: uiEl(), val: uiEl(), clean: uiEl() };
  legacyRow.clean.disabled = true; legacyRow.clean.textContent = '清理'; legacyRow.row.style.display = 'none';
  elements['wbs-storage-row-legacy-data'] = legacyRow.row;
  for (const key of ['row', 'sub', 'val', 'clean']) elements[`wbs-storage-row-legacy-data-${key}`] = legacyRow[key];
  const card = { querySelector: (selector) => elements[selector.replace(/^#/, '')] || null };
  const calls = { api: [], toasts: [], confirms: [], disposers: [], timers: [], cleared: [], tabs: [], intervals: [], clearedIntervals: [] };
  const sandbox = {
    pcPane: { querySelector: (selector) => (selector === '#wbs-storage-card' ? card : null) }, root: {}, document: { hidden: false, createElement: () => uiEl(), body: { appendChild() {} } },
    applyI18n() {}, wbsCleanupTr: (value) => value, wbsFormatListTime: () => '', wbsConfirm: (opts) => calls.confirms.push(opts), toast: (msg, isError) => calls.toasts.push({ msg, isError }),
    registerDisposer: (fn) => calls.disposers.push(fn), switchTab: (name) => calls.tabs.push(name), Date: { now: () => NOW_UI },
    setTimeout: (fn, ms) => { calls.timers.push({ id: calls.timers.length + 1, fn, ms }); return calls.timers.length; }, clearTimeout: (id) => calls.cleared.push(id), setInterval: (fn, ms) => { calls.intervals.push({ id: calls.intervals.length + 1, fn, ms }); return calls.intervals.length; }, clearInterval: (id) => calls.clearedIntervals.push(id),
    api: (url, opts) => { const request = { url, method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null }; calls.api.push(request); try { return Promise.resolve(onApi ? onApi(request) : overviewFixture({})); } catch (error) { return Promise.reject(error); } },
    Promise, JSON, Number, String, Array, Object, Error, Math,
  };
  vm.createContext(sandbox);
  const start = injectSource.indexOf('function wireStorageUsage() {'), end = injectSource.indexOf('function wireClientLaunchSettings(scope) {', start);
  vm.runInContext(injectSource.slice(start, end), sandbox, { filename: 'inject-storage-usage.js' });
  return { sandbox, calls, rows, elements };
}
const apiCalls = (harness, url) => harness.calls.api.filter((item) => item.url === url);

test('存储占用卡旧版数据目录行：仅支持时显示 清理先预览再自绘确认 成功后隐藏', async () => {
  const category = (supported) => supported
    ? { supported: true, path: 'C:\\legacy', bytes: 3 * MB, files: 12, cleanableBytes: 3 * MB, cleanableCount: 1, incomplete: false, scanning: false, updatedAt: NOW_UI, error: null }
    : { supported: false, path: '', bytes: 0, files: 0, cleanableBytes: 0, cleanableCount: 0, scanning: false, updatedAt: NOW_UI, error: null };
  const hidden = uiHarness((request) => request.url.startsWith('/api/storage/overview') ? overviewFixture() : { ok: true });
  hidden.sandbox.wireStorageUsage(); await flush();
  assert.equal(hidden.rows['legacy-data'].row.style.display, 'none', '没有旧版数据目录时不显示该行');
  assert.equal(hidden.rows['legacy-data'].clean.disabled, true);
  const hiddenUnsupported = uiHarness((request) => request.url.startsWith('/api/storage/overview') ? overviewFixture(category(false)) : { ok: true });
  hiddenUnsupported.sandbox.wireStorageUsage(); await flush();
  assert.equal(hiddenUnsupported.rows['legacy-data'].row.style.display, 'none', '不支持时不显示旧版数据目录行');
  let supported = true;
  const h = uiHarness((request) => {
    if (request.url.startsWith('/api/storage/overview')) return overviewFixture(category(supported));
    if (request.body && request.body.preview) return { ok: true, preview: true, supported: true, path: 'C:\\legacy', bytes: 3 * MB, files: 12, cleanableBytes: 3 * MB, cleanableCount: 1 };
    supported = false;
    return { ok: true, supported: true, removed: 1, removedBytes: 3 * MB, skipped: 0, files: 12 };
  });
  h.sandbox.wireStorageUsage(); await flush();
  const row = h.rows['legacy-data'];
  assert.equal(row.row.style.display, '', '支持时显示旧版数据目录行');
  assert.equal(row.val.textContent, '3.0 MB');
  assert.equal(row.sub.textContent, '迁移后保留的旧版数据 确认迁移无误后可移入回收站');
  assert.equal(row.clean.disabled, false);
  row.clean.click(); await flush();
  assert.deepEqual(apiCalls(h, '/api/storage/legacy-data/cleanup')[0].body, { preview: true });
  const confirm = h.calls.confirms[0];
  assert.equal(confirm.title, '清理旧版数据目录');
  assert.deepEqual(Array.from(confirm.lines), ['将旧版数据目录移入系统回收站 不会直接删除', '移入回收站 释放 3.0 MB']);
  assert.equal(confirm.okText, '移入回收站');
  confirm.onCancel(); assert.equal(row.clean.disabled, false); assert.equal(apiCalls(h, '/api/storage/legacy-data/cleanup').length, 1);
  row.clean.click(); await flush(); h.calls.confirms[1].onConfirm(); await flush();
  assert.deepEqual(apiCalls(h, '/api/storage/legacy-data/cleanup').filter((item) => item.body.confirm === true)[0].body, { confirm: true });
  assert.deepEqual(h.calls.toasts[0], { msg: '已清理旧版数据 释放 3.0 MB', isError: false });
  assert.equal(h.calls.api[h.calls.api.length - 1].url, '/api/storage/overview?refresh=1');
  assert.equal(row.row.style.display, 'none', '清理后旧行自动隐藏');
});

test('旧版数据目录后台测量时主存储卡保持数值 仅该行显示计算中并轮询', async () => {
  let scanning = true;
  const h = uiHarness((request) => {
    if (!request.url.startsWith('/api/storage/overview')) return { ok: true };
    return overviewFixture(scanning
      ? { supported: true, path: 'C:////legacy', bytes: 0, files: 0, cleanableBytes: 0, cleanableCount: 0, incomplete: false, scanning: true, updatedAt: 0, error: null }
      : { supported: true, path: 'C:////legacy', bytes: 3 * MB, files: 12, cleanableBytes: 3 * MB, cleanableCount: 1, incomplete: false, scanning: false, updatedAt: NOW_UI, error: null });
  });
  h.sandbox.wireStorageUsage(); await flush();
  assert.equal(h.elements['wbs-storage-total'].textContent, '0.0 MB', '旧版数据测量不把整张存储卡停在计算中');
  assert.equal(h.rows['legacy-data'].row.style.display, '');
  assert.equal(h.rows['legacy-data'].val.textContent, '计算中');
  assert.ok(h.calls.timers.some((item) => item.ms === 400), '旧版数据行测量中单独轮询');
  scanning = false;
  const poll = h.calls.timers.filter((item) => item.ms === 400).pop();
  poll.fn(); await flush();
  assert.equal(h.rows['legacy-data'].val.textContent, '3.0 MB');
});

function routeBlock() {
  const start = daemonSource.indexOf("if (req.method === 'GET' && p === '/api/client-temp') {"), end = daemonSource.indexOf("if (req.method === 'GET' && p === '/api/client-launch-settings') {", start);
  assert.ok(start > 0 && end > start, '存储与临时文件路由源码必须可定位');
  return daemonSource.slice(start, end);
}
function routeStubs(overrides = {}) {
  const calls = {};
  const storageUsageStub = {
    getClientTemp: () => ({ supported: true, bytes: 5 }), getOverview: () => ({ profile: WB, updatedAt: 1, refreshing: false, categories: {} }), refresh: (key) => { calls.refresh = key; return Promise.resolve(); },
    previewLegacyDataCleanup: () => { calls.previewLegacy = (calls.previewLegacy || 0) + 1; return Promise.resolve({ supported: true, path: 'C:\\legacy', bytes: 100, files: 2, cleanableBytes: 100, cleanableCount: 1 }); },
    runLegacyDataCleanup: () => { calls.runLegacy = (calls.runLegacy || 0) + 1; return Promise.resolve({ ok: true, supported: true, removed: 1, removedBytes: 100, skipped: 0, files: 2 }); },
    ...overrides,
  };
  return { storageUsage: storageUsageStub, calls };
}
async function callRoute(context, { method, path: pathname, body }) {
  const url = new URL('http://127.0.0.1:47832' + pathname), records = [], json = (res, code, obj) => { records.push({ code, obj }); return code; }, sandbox = { URL };
  vm.createContext(sandbox);
  const block = vm.runInContext(`(async function (p, req, res, url, json, readBody, storageUsage, PROFILE, DATA_DIR, requestClientTempCleanup, process) {\n${routeBlock()}\n})`, sandbox, { filename: 'daemon-storage-routes.js' });
  await block(url.pathname, { method, headers: {} }, {}, url, json, () => Promise.resolve(body === undefined ? {} : body), context.storageUsage, { id: 'workbuddy-cn', capabilities: { clientTempCleanup: true } }, 'C:\\data', () => ({ supported: true, pending: false }), { platform: 'win32' });
  assert.equal(records.length, 1, '路由必须恰好返回一次响应');
  return { code: records[0].code, body: plain(records[0].obj) };
}

test('旧版数据目录清理路由校验参数并位于统一鉴权之后', async () => {
  let stub = routeStubs();
  assert.equal((await callRoute(stub, { method: 'POST', path: '/api/storage/legacy-data/cleanup', body: {} })).code, 400);
  let out = await callRoute(stub, { method: 'POST', path: '/api/storage/legacy-data/cleanup', body: { preview: true } });
  assert.deepEqual([out.code, out.body.preview, out.body.bytes, stub.calls.previewLegacy, stub.calls.runLegacy], [200, true, 100, 1, undefined]);
  out = await callRoute(stub, { method: 'POST', path: '/api/storage/legacy-data/cleanup', body: { confirm: true } });
  assert.deepEqual([out.code, out.body.removed, stub.calls.runLegacy], [200, 1, 1]);
  out = await callRoute(routeStubs({ previewLegacyDataCleanup: () => Promise.resolve({ supported: false, reason: 'legacy-missing' }) }), { method: 'POST', path: '/api/storage/legacy-data/cleanup', body: { preview: true } });
  assert.deepEqual([out.code, out.body.error], [400, '没有可清理的旧版数据']);
  out = await callRoute(routeStubs({ runLegacyDataCleanup: () => Promise.resolve({ ok: false, supported: true, error: '移入回收站失败 请重试', removed: 0, removedBytes: 0, skipped: 0 }) }), { method: 'POST', path: '/api/storage/legacy-data/cleanup', body: { confirm: true } });
  assert.deepEqual([out.code, out.body.error, out.body.removed], [400, '移入回收站失败 请重试', 0]);
  out = await callRoute(routeStubs({ runLegacyDataCleanup: () => Promise.reject(new Error('')) }), { method: 'POST', path: '/api/storage/legacy-data/cleanup', body: { confirm: true } });
  assert.deepEqual([out.code, out.body.error], [500, '清理旧版数据失败 请重试']);
  stub = routeStubs();
  await callRoute(stub, { method: 'GET', path: '/api/storage/overview?refresh=1&category=legacyDataDir' });
  assert.equal(stub.calls.refresh, 'legacyDataDir');
  const authPos = daemonSource.indexOf('if (!isApiRequestAuthorized(req, p)) {');
  assert.ok(authPos > 0 && daemonSource.indexOf("req.method === 'POST' && p === '/api/storage/legacy-data/cleanup'") > authPos, '新路由必须位于统一鉴权之后');
  const publicList = daemonSource.match(/const PUBLIC_API_PATHS = new Set\(\[([\s\S]*?)\]\);/);
  assert.doesNotMatch(publicList[1], /\/api\/storage/, '新增接口不能进入公开免 token 名单');
});
