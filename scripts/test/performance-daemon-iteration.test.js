'use strict';

// 后端性能迭代：大 JSON gzip、同步指纹缓存异步序列化、meta/共享池状态短缓存、
// 会话列表响应缓存与定时任务降频的回归保护。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { WINDOWS_TRANSIENT_CODES } = require('../atomic-file-write.js');
const lib = require('../lib.js');

const daemonSource = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function extractJsonSandbox() {
  const start = daemonSource.indexOf('function json(res, code, obj) {');
  const end = daemonSource.indexOf('\n}', start) + 2;
  assert.ok(start > 0 && end > start, 'json() 必须可定位');
  const sandbox = { Buffer, zlib };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.json = json;', sandbox);
  return sandbox.json;
}

function fakeRes(acceptEncoding) {
  return {
    writableEnded: false, destroyed: false, headersSent: false,
    __wbsAcceptEncoding: acceptEncoding,
    status: 0, headers: null, body: null,
    writeHead(code, headers) { this.status = code; this.headers = headers; this.headersSent = true; },
    end(body) { this.body = body; this.writableEnded = true; },
  };
}

test('json 大响应在客户端支持 gzip 时压缩并带正确头，小响应与其他情况保持明文', () => {
  const json = extractJsonSandbox();
  const large = { ok: true, items: Array.from({ length: 3000 }, (_, i) => ({ id: 'session-' + i, title: '标题 ' + i })) };

  const plain = fakeRes('identity');
  json(plain, 200, large);
  assert.equal(plain.headers['Content-Encoding'], undefined);
  assert.equal(plain.headers['Content-Length'], Buffer.byteLength(JSON.stringify(large)));
  assert.equal(typeof plain.body, 'string');

  const gz = fakeRes('gzip, deflate, br');
  json(gz, 200, large);
  assert.equal(gz.headers['Content-Encoding'], 'gzip');
  assert.match(gz.headers.Vary, /Accept-Encoding/);
  assert.equal(gz.headers['Content-Length'], gz.body.length);
  assert.equal(zlib.gunzipSync(gz.body).toString('utf8'), JSON.stringify(large));
  assert.ok(gz.body.length < plain.headers['Content-Length'], '压缩后应更小');

  const uncachedSecond = fakeRes('gzip');
  json(uncachedSecond, 200, large);
  assert.deepEqual(uncachedSecond.body, gz.body, '相同响应的 gzip 结果可复用');

  const small = fakeRes('gzip');
  json(small, 200, { ok: true });
  assert.equal(small.headers['Content-Encoding'], undefined);
  assert.equal(small.body, '{"ok":true}');

  const refused = fakeRes('identity');
  json(refused, 200, large);
  assert.equal(refused.headers['Content-Encoding'], undefined);

  const cors = fakeRes('gzip');
  cors.__wbsCorsOrigin = 'http://127.0.0.1:47832';
  json(cors, 200, large);
  assert.equal(cors.headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:47832');
  assert.equal(cors.headers.Vary, 'Origin, Accept-Encoding');
});

function cacheBlock() {
  const start = daemonSource.indexOf('const SESSION_SYNC_CACHE_LIMIT = 100000;');
  const end = daemonSource.indexOf('function sessionCopyRowRevision(row) {', start);
  assert.ok(start > 0 && end > start, '缓存读写实现必须可定位');
  return daemonSource.slice(start, end);
}

test('同步缓存异步分片序列化：让出事件循环且写出的 JSON 与原格式等价', async () => {
  const written = [];
  let yieldCount = 0;
  const sandbox = {
    DATA_DIR: path.join(os.tmpdir(), 'wd-perf-cache-' + crypto.randomBytes(4).toString('hex')),
    fs: {
      readFileSync: fs.readFileSync,
      promises: {
        mkdir: async () => {},
        open: async () => ({
          writeFile: async (content) => { written.push(content); },
          sync: async () => {},
          close: async () => {},
        }),
        rename: async () => {},
        unlink: async () => {},
      },
    },
    path, crypto,
    setTimeout: (fn) => { const h = { fn, unref() {} }; return h; },
    clearTimeout: () => {},
    setImmediate: (fn) => { yieldCount += 1; setImmediate(fn); },
    Date,
    process: { platform: process.platform, pid: process.pid },
    WINDOWS_TRANSIENT_CODES,
  };
  vm.createContext(sandbox);
  vm.runInContext(cacheBlock() + '\nthis.api = { getSessionSyncCache, flushSessionSyncCacheSave, state: () => sessionSyncCacheState };', sandbox);
  const map = sandbox.api.getSessionSyncCache();
  for (let i = 0; i < 150; i += 1) {
    map.set('uid/session-' + i + '.jsonl', { hash: 'h' + i, size: i, mtimeMs: 10 + i, ctimeMs: 20 + i });
  }
  assert.equal(await sandbox.api.flushSessionSyncCacheSave(), true);
  assert.ok(yieldCount >= 2, '超过分片阈值必须让出事件循环，实际 ' + yieldCount);
  const saved = JSON.parse(written[0]);
  assert.equal(saved.version, 2);
  assert.equal(Object.keys(saved.entries).length, 150);
  assert.deepEqual(saved.entries['uid/session-7.jsonl'], { hash: 'h7', size: 7, mtimeMs: 17, ctimeMs: 27 });
  assert.match(daemonSource, /startServer\(\);[\s\S]{0,300}getSessionSyncCache\(\)[\s\S]{0,200}1200/, '端口监听后空闲预热会话缓存');
});

test('lib readMeta 指纹缓存：只读查询命中缓存且写盘/恢复/删号后立即失效', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-perf-meta-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  lib.ensureDirs(root);
  lib.writeSharedSessionPool(root, { enabled: true });
  const first = lib.readSharedSessionPool(root);
  assert.equal(first.enabled, true);
  first.enabled = false; // 修改返回值不能污染缓存
  assert.equal(lib.readSharedSessionPool(root).enabled, true);
  lib.writeSharedSessionPool(root, { enabled: false });
  assert.equal(lib.readSharedSessionPool(root).enabled, false, '写入后缓存必须失效');
  const revision = lib.metaWriteRevision();
  lib.setAccountOrder(root, { mode: 'fixed', uids: [] });
  assert.ok(lib.metaWriteRevision() > revision, '写盘推进元数据版本');
  const order = lib.getAccountOrder(root);
  order.mode = 'expiry';
  assert.equal(lib.getAccountOrder(root).mode, 'fixed');
  lib.invalidateMetaCache(root);
  assert.equal(lib.getAccountOrder(root).mode, 'fixed');
});

test('共享池状态探测结果按 TTL 缓存，meta 写入或显式失效后立刻重新读取', () => {
  const start = daemonSource.indexOf('const SHARED_POOL_STATUS_CACHE_MS = 10000;');
  const end = daemonSource.indexOf('\n// ===== 共享池工作区去重 =====', start);
  assert.ok(start > 0 && end > start, 'sharedPoolPublicStatus 必须可定位');
  const calls = { backup: 0, inspect: 0 };
  let revision = 1;
  let clock = 1000;
  const sandbox = {
    fs: { statSync: () => { throw new Error('missing'); } },
    path, DATA_DIR: '/sandbox-data',
    PROFILE: { kind: 'workbuddy', capabilities: { sharedPool: true } },
    activePoolMigration: null,
    metaWriteRevision: () => revision,
    readSharedSessionPool: () => ({ enabled: true, backupDir: '', deduped: {} }),
    inspectJournal: () => { calls.inspect += 1; return { recoveryRequired: false, journal: null, reason: '' }; },
    sharedPoolJournalSummary: () => null,
    readSharedPoolBackupInfo: () => { calls.backup += 1; return { exists: true, dir: '/b', createdAt: null, files: [], bytes: 0 }; },
    sharedPoolDbFileName: () => 'workbuddy.db',
    codeBuddyFiles: null,
    sharedPoolRestoreBlocked: null,
    readSharedPoolRestoreError: () => null,
    Date: { now: () => clock },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.status = sharedPoolPublicStatus; this.invalidate = invalidateSharedPoolStatusCache;', sandbox);
  const first = sandbox.status();
  assert.deepEqual([first.backup.exists, calls.backup, calls.inspect], [true, 1, 1]);
  clock += 500;
  sandbox.status();
  assert.deepEqual([calls.backup, calls.inspect], [1, 1], 'TTL 内复用探测结果');
  revision += 1;
  sandbox.status();
  assert.deepEqual([calls.backup, calls.inspect], [2, 2], 'meta 写版本变化立即失效');
  sandbox.status();
  sandbox.invalidate();
  sandbox.status();
  assert.deepEqual([calls.backup, calls.inspect], [3, 3], '显式失效后重读');
  clock += 11000;
  sandbox.status();
  assert.deepEqual([calls.backup, calls.inspect], [4, 4], 'TTL 过期重读');
});

test('会话列表响应短缓存依赖版本号与元数据版本，写操作后首次请求换新', () => {
  const start = daemonSource.indexOf('let sessionListRevision = 0;');
  const end = daemonSource.indexOf('\n// 官方客户端的侧边栏只认', start);
  assert.ok(start > 0 && end > start, '列表版本号实现必须可定位');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.api = { bump: bumpSessionListRevision, revision: () => sessionListRevision, cache: () => sessionsListResponseCache, setCache: (v) => { sessionsListResponseCache = v; } };', sandbox);
  sandbox.api.setCache({ key: 'x', at: Date.now(), value: { ok: true } });
  sandbox.api.bump();
  assert.equal(sandbox.api.cache(), null, '删除/恢复等写操作递增版本并清空响应缓存');
  assert.equal(sandbox.api.revision(), 1);
  const route = daemonSource.slice(daemonSource.indexOf("if (req.method === 'GET' && p === '/api/sessions') {"), daemonSource.indexOf("if (req.method === 'GET' && p === '/api/sessions/workspaces')"));
  assert.match(route, /sessionListRevision, metaWriteRevision\(\), dbPrint/, '缓存键包含版本号与元数据版本');
  assert.match(route, /sessionsListResponseCache\.key === sessionsCacheKey/);
  assert.match(route, /if \(sessionsCacheKey\) \{\s*sessionsListResponseCache =/, '成功响应写入缓存');
});

test('空闲任务降载与启动预热配置保持 watchdog 热重载语义', () => {
  assert.match(daemonSource, /const codeReloadTimer = setInterval\(\(\) => \{[\s\S]*?\}, 15000\);/, '代码热重载轮询降为 15 秒');
  assert.match(daemonSource, /if \(watchdogAvailable\(\)\) \{[\s\S]*?pendingCodeSignature !== next/, '仍要求连续两个周期签名一致');
  assert.match(daemonSource, /readAutomationRawSnapshotCached\(\)/, 'watch 长轮询使用短缓存快照');
  assert.match(daemonSource, /const OFFICIAL_DELETION_WATCH_INTERVAL_MS = 2000;/, '官方删除监视间隔常量文本保持不变');
  assert.match(daemonSource, /builtin-assets-fingerprint\.json/, '内置壁纸按指纹缓存跳过重复整文件比较');
});
