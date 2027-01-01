'use strict';
// 存储/统计性能迭代：只读连接复用与批量查询、请求归属增量读取、
// token 缓存异步落盘、搜索脏会话批次共享会话快照。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createCreditUsageStore } = require('../credit-usage-store.js');
const { invalidateReadCache } = require('../session-db.js');
const { scanTokenStatsCached, flushTokenCacheWrites, dateBounds, MAX_CACHE_DAYS } = require('../token-stats.js');
const { createSessionSearch } = require('../session-search.js');

let nodeSqlite = null;
try { nodeSqlite = require('node:sqlite'); } catch (_) { /* 无 node:sqlite 时跳过存储开关计数 */ }
const hasNodeSqlite = !!(nodeSqlite && typeof nodeSqlite.DatabaseSync === 'function');
const sqliteOnly = { skip: !hasNodeSqlite };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function tempRoot(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  });
  return root;
}

function countingSqlite() {
  const stats = { reads: 0, writes: 0 };
  const module = {
    DatabaseSync: class extends nodeSqlite.DatabaseSync {
      constructor(...args) {
        super(...args);
        if (args[1] && args[1].readOnly) stats.reads += 1;
        else stats.writes += 1;
      }
    },
  };
  return { module, stats };
}

test('临时库默认不复用长连接：批量读取合并连接且写入后立即读到新数据', sqliteOnly, async (t) => {
  const root = tempRoot(t, 'wbs-perf-credit-batch-');
  const dbPath = path.join(root, 'usage.db');
  const { module, stats } = countingSqlite();
  const store = createCreditUsageStore({ dbPath, profileId: 'workbuddy-cn', nodeSqlite: module });
  await store.initialize();
  await store.saveCreditRecords('u1', [
    { requestId: 'r1', requestTime: 1000, usageDate: '2026-01-01', credit: 2.5, model: 'm1' },
  ]);
  stats.reads = 0;
  const first = await store.listDailyUsage(['u1'], '2026-01-01');
  assert.equal(first.u1.used, 2.5);
  assert.equal(stats.reads, 1, '今日用量 3 条查询必须共用同一条只读连接');
  await store.saveCreditRecords('u1', [
    { requestId: 'r2', requestTime: 2000, usageDate: '2026-01-01', credit: 4, model: 'm1' },
  ]);
  const second = await store.listDailyUsage(['u1'], '2026-01-01');
  assert.equal(second.u1.used, 6.5, '写后读必须看到新记录，不能读到旧连接快照');
  assert.equal(stats.reads, 2, '临时路径读取后立即关连接，不长期锁文件');
  assert.equal(fs.existsSync(dbPath), true);
});

test('显式启用只读连接复用：跨请求复用同一连接且写后读仍可见', sqliteOnly, async (t) => {
  const root = tempRoot(t, 'wbs-perf-credit-reuse-');
  const dbPath = path.join(root, 'usage.db');
  t.after(() => { try { invalidateReadCache(dbPath); } catch (_) {} });
  const { module, stats } = countingSqlite();
  const store = createCreditUsageStore({
    dbPath, profileId: 'workbuddy-cn', nodeSqlite: module, cacheReadConnections: true,
  });
  await store.initialize();
  await store.saveCreditRecords('u1', [
    { requestId: 'r1', requestTime: 1000, usageDate: '2026-01-02', credit: 1, model: 'm1' },
  ]);
  const opensAfterSetup = stats.reads;
  assert.ok(opensAfterSetup <= 1, '初始化阶段的只读查询也只打开一条连接，实际 ' + opensAfterSetup);
  assert.equal((await store.listDailyUsage(['u1'], '2026-01-02')).u1.used, 1);
  assert.equal(stats.reads, opensAfterSetup);
  assert.equal((await store.listDailyUsage(['u1'], '2026-01-02')).u1.used, 1);
  assert.equal(stats.reads, opensAfterSetup, '第二次读取复用同一条只读连接');
  await store.saveCreditRecords('u1', [
    { requestId: 'r2', requestTime: 2000, usageDate: '2026-01-02', credit: 3, model: 'm1' },
  ]);
  assert.equal((await store.listDailyUsage(['u1'], '2026-01-02')).u1.used, 4, '复用连接不缓存旧读事务');
  assert.equal(stats.reads, opensAfterSetup, '写操作走独立写连接，不影响只读连接复用');
  assert.equal(invalidateReadCache(dbPath), 1, '显式失效后关闭只读句柄，临时目录可清理');
});

test('请求归属增量读取覆盖新增与修订，并支持时间窗口', async (t) => {
  const root = tempRoot(t, 'wbs-perf-request-owners-');
  const dbPath = path.join(root, 'usage.db');
  const store = createCreditUsageStore({ dbPath, profileId: 'workbuddy-cn' });
  const now = Date.UTC(2026, 0, 10, 12, 0, 0);
  await store.saveCreditRecords('u-old', [
    { requestId: 'req-old', requestTime: now - 10 * 86400000, usageDate: '2025-12-31', credit: 1, model: 'm1' },
  ]);
  await store.saveCreditRecords('u1', [
    { requestId: 'req-1', requestTime: now, usageDate: '2026-01-10', credit: 1, model: 'm1' },
  ]);
  const first = await store.listRequestOwners();
  assert.equal(first.get('req-old'), 'u-old');
  assert.equal(first.get('req-1'), 'u1');
  await store.saveCreditRecords('u2', [
    { requestId: 'req-2', requestTime: now + 1000, usageDate: '2026-01-10', credit: 1, model: 'm1' },
  ]);
  const second = await store.listRequestOwners();
  assert.equal(second.get('req-2'), 'u2', '增量读取必须包含新增请求');
  assert.equal(second.get('req-1'), 'u1');
  const windowed = await store.listRequestOwners({ since: now - 7 * 86400000 });
  assert.equal(windowed.has('req-old'), false, '窗口查询只返回窗口内记录');
  assert.equal(windowed.get('req-1'), 'u1');
  assert.equal(windowed.get('req-2'), 'u2');
  const full = await store.listRequestOwners({ full: true });
  assert.equal(full.size, 3, '强制全量重读仍返回完整映射');
});

test('token 缓存大快照异步单飞落盘，内存一致且最终原子文件为最新版本', async (t) => {
  const root = tempRoot(t, 'wbs-perf-token-cache-');
  const cacheFile = path.join(root, '.workbabby-token-stats-cache.json');
  const now = Date.UTC(2026, 11, 12, 12, 0, 0);
  t.after(async () => { try { await flushTokenCacheWrites(); } catch (_) {} });
  const file = path.join(root, 'projects', 'demo', 'session-async.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = [];
  for (let i = 0; i < 4; i++) {
    lines.push(JSON.stringify({
      type: 'message', id: 'm-' + i, sessionId: 'session-async',
      timestamp: now - i * 60000,
      message: { usage: { input_tokens: 100 + i, output_tokens: 10 } },
    }));
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const baseOptions = { days: 7, now, cacheFile, asyncCacheWrite: true };
  const first = scanTokenStatsCached(root, baseOptions);
  assert.equal(first.cacheHit, false);
  assert.equal(first.cacheReady, true);
  assert.equal(fs.existsSync(cacheFile), false, '异步写入先让出事件循环，不阻塞本次扫描返回');
  // 同进程下一次读取立即看到内存里的新快照，不等磁盘落盘。
  const second = scanTokenStatsCached(root, baseOptions);
  assert.equal(second.cacheHit, true, '同进程读取立即命中内存新快照');
  assert.equal(second.totals.input, 406);
  // 新增一条后再次触发异步写：单飞队列只保留最新版本，临时文件不互相覆盖。
  const extra = JSON.stringify({
    type: 'message', id: 'm-extra', sessionId: 'session-async', timestamp: now - 30000,
    message: { usage: { input_tokens: 1, output_tokens: 1 } },
  });
  fs.appendFileSync(file, extra + '\n');
  await tick();
  const third = scanTokenStatsCached(root, baseOptions);
  assert.equal(third.totals.input, 407);
  await flushTokenCacheWrites();
  assert.equal(fs.existsSync(cacheFile), true, 'flush 后缓存文件已原子落盘');
  const disk = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  assert.equal(disk.version, 11);
  const entries = Object.values(disk.todayFiles).flatMap((item) => item.entries);
  assert.equal(entries.reduce((sum, entry) => sum + Number(entry.input || 0), 0), 407);
  const leftovers = fs.readdirSync(root).filter((name) => name.includes('.tmp'));
  assert.deepEqual(leftovers, [], '原子写入完成后不残留临时文件');
  const bounds = dateBounds(now, { days: MAX_CACHE_DAYS });
  assert.ok(disk.cutoff <= bounds.from);
});

test('搜索批次索引共享一次会话列表快照，仍能逐会话写入与检索', async (t) => {
  const root = tempRoot(t, 'wbs-perf-session-search-');
  const files = { 'session-1': 'alpha token', 'session-2': 'beta token', 'session-3': 'gamma token' };
  for (const [id, text] of Object.entries(files)) {
    const dir = path.join(root, 'projects', 'demo');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, id + '.jsonl'), JSON.stringify({ text }) + '\n');
  }
  let loads = 0;
  const sessions = Object.keys(files).map((id) => ({
    id, user_id: 'u1', title: 't-' + id, cwd: 'E:\\demo', updated_at: Date.now(),
  }));
  const search = createSessionSearch({
    dbPath: path.join(root, 'index.sqlite'), dataRoot: root, log: () => {},
    listSessions: async () => { loads += 1; return sessions.slice(); },
  });
  t.after(() => { try { search.close(); } catch (_) {} });
  await search.initialize();
  const results = await search.indexSessionsNow(['session-1', 'session-2', 'session-3']);
  assert.deepEqual(results.map((item) => item.reason), ['indexed', 'indexed', 'indexed']);
  assert.equal(loads, 1, '批次索引只读取一次会话列表快照');
  assert.equal(search.status().indexed, 3);
  assert.equal(search.search({ q: 'beta token' }).results[0].sessionId, 'session-2');
});
