'use strict';
// 冷路径迭代回归：会话体积缓存按活动时间失效、目录级扫描缓存与并发遍历、
// 路径索引 TTL、空闲预热不抢启动，以及删除/写入后的即时失效语义。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { readSessionSizes } = require('../session-sync.js');
const { buildTranscriptFileIndex } = require('../transcript-file-index.js');

const daemonSource = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function tempRoot(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function sizeSandbox(initialSizes = {}) {
  const start = daemonSource.indexOf('const SESSION_SIZE_CACHE_FILE =');
  const end = daemonSource.indexOf('// WorkBuddy 将会话正文保存在', start);
  assert.ok(start > 0 && end > start, '体积缓存实现必须可定位');
  const state = { calls: [], sizes: new Map(Object.entries(initialSizes)) };
  const sandbox = {
    fs: {
      readFileSync: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
      promises: {
        mkdir: async () => {},
        writeFile: async () => {},
        rename: async () => {},
      },
    },
    path,
    DATA_DIR: path.join(os.tmpdir(), 'wd-coldpath-data'),
    resolveSessionDbPath: () => path.join(os.tmpdir(), 'wd-coldpath-data', 'workbuddy.db'),
    sessionSync: {
      readSessionSizes: async (_root, ids) => {
        state.calls.push(ids.slice());
        await new Promise((resolve) => setImmediate(resolve));
        const map = new Map();
        for (const id of ids) map.set(id, state.sizes.has(id) ? state.sizes.get(id) : 1024);
        return map;
      },
    },
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    Date,
    // 与宿主共享集合构造函数，options.visible/activityById 的 instanceof 判定才成立。
    Map, Set, Promise,
    normalizeAutoCopyLineages: () => false,
    getAutoCopyRules: () => ({ allSessions: false, sessionIds: [], workspaces: [] }),
    readSharedSessionPool: () => ({ enabled: false }),
    sharedPoolPublicStatus: () => ({ enabled: false }),
    sqliteQuery: async () => [],
    currentAccount: () => ({ uid: '' }),
    sessionRangeMs: () => 0,
    PROFILE: { capabilities: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) +
    '\nthis.api = { readSessionSizesCached, invalidateSessionSize, invalidateAllSessionSizes, prewarmSessionsColdPath, getCache: () => sessionSizeCache };', sandbox);
  return { api: sandbox.api, state };
}

test('体积缓存按活动时间失效：无新活动复用，有新活动或显式失效立即重算', async () => {
  const { api, state } = sizeSandbox({ a: 11, b: 22 });
  const visible = new Set(['a', 'b']);
  const activity = new Map([['a', 100], ['b', 100]]);
  const first = await api.readSessionSizesCached(['a', 'b'], { visible, activityById: activity });
  // 预置缓存（at 为远过去）让两项都需要重算一次。
  assert.deepEqual(state.calls.length, 1);
  assert.equal(first.get('a'), 11);
  assert.equal(first.get('b'), 22);

  // 没有新活动：命中缓存，不再调用扫描。
  const second = await api.readSessionSizesCached(['a', 'b'], { visible, activityById: activity });
  assert.equal(state.calls.length, 1, '活动时间未变不应重新扫描');
  assert.equal(second.get('a'), 11);
  assert.equal(second.get('b'), 22);

  // 活动时间晚于缓存时刻：只重算该会话，另一会话继续命中缓存。
  state.sizes.set('a', 33);
  const future = Date.now() + 60000;
  const third = await api.readSessionSizesCached(['a', 'b'], {
    visible, activityById: new Map([['a', future], ['b', 100]]),
  });
  assert.equal(state.calls.length, 2);
  assert.deepEqual(Array.from(state.calls[1]), ['a'], '只重算有新活动的会话');
  assert.equal(third.get('a'), 33);
  assert.equal(third.get('b'), 22);

  // 删除/写入失效：显式失效后必须立即重新扫描，不能靠长 TTL 返回旧体积。
  state.sizes.set('b', 44);
  api.invalidateSessionSize('b');
  const fourth = await api.readSessionSizesCached(['a', 'b'], { visible, activityById: activity });
  assert.deepEqual(Array.from(state.calls.at(-1)), ['b']);
  assert.equal(fourth.get('b'), 44);

  api.invalidateAllSessionSizes();
  await api.readSessionSizesCached(['a', 'b'], { visible, activityById: activity });
  assert.deepEqual(Array.from(state.calls.at(-1)).sort(), ['a', 'b']);
});

test('并发读取共享同一批 in-flight 体积扫描，不重复遍历附件目录', async () => {
  const { api, state } = sizeSandbox({ c: 77 });
  const options = { visible: new Set(['c']), activityById: new Map([['c', 1]]) };
  const [left, right] = await Promise.all([
    api.readSessionSizesCached(['c'], options),
    api.readSessionSizesCached(['c'], options),
  ]);
  assert.equal(state.calls.length, 1, '并发请求只应触发一次扫描');
  assert.equal(left.get('c'), 77);
  assert.equal(right.get('c'), 77);
});

test('会话体积目录缓存：附件目录新增文件立即反映，符号链接不计数', async (t) => {
  const root = tempRoot(t, 'wd-coldpath-sizes-');
  const project = path.join(root, 'projects', 'proj-a');
  const attachment = path.join(project, 'sess-1');
  fs.mkdirSync(path.join(attachment, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(project, 'sess-1.jsonl'), 'x'.repeat(100));
  fs.writeFileSync(path.join(attachment, 'part.bin'), 'y'.repeat(50));
  fs.writeFileSync(path.join(attachment, 'nested', 'deep.bin'), 'z'.repeat(10));

  const first = await readSessionSizes(root, ['sess-1']);
  assert.equal(first.get('sess-1'), 160);
  const warm = await readSessionSizes(root, ['sess-1']);
  assert.equal(warm.get('sess-1'), 160, '目录指纹未变时可复用目录缓存');

  fs.writeFileSync(path.join(attachment, 'nested', 'added.bin'), 'w'.repeat(7));
  const afterAdd = await readSessionSizes(root, ['sess-1']);
  assert.equal(afterAdd.get('sess-1'), 167, '目录 mtime 变化必须重新统计');

  fs.writeFileSync(path.join(project, 'sess-2.jsonl'), 'n'.repeat(20));
  const many = await readSessionSizes(root, ['sess-1', 'sess-2', 'missing']);
  assert.equal(many.get('sess-2'), 20);
  assert.equal(many.get('missing'), 0);

  let linked = false;
  try {
    fs.symlinkSync(path.join(root, 'outside.bin'), path.join(attachment, 'link.bin'));
    linked = true;
  } catch (_) { /* Windows 无符号链接权限时跳过该断言 */ }
  if (linked) {
    fs.writeFileSync(path.join(root, 'outside.bin'), 'o'.repeat(500));
    const withLink = await readSessionSizes(root, ['sess-1']);
    assert.equal(withLink.get('sess-1'), 167, '符号链接不能被计入会话体积');
  }
});

test('路径索引指纹校验保持即时失效，缓存 TTL 上调减少重复枚举项目目录', async (t) => {
  const root = tempRoot(t, 'wd-coldpath-index-');
  const project = path.join(root, 'projects', 'p1');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'one.jsonl'), '{}\n');
  const first = await buildTranscriptFileIndex(root);
  const second = await buildTranscriptFileIndex(root);
  assert.equal(second, first, '目录指纹未变时复用路径索引');
  assert.equal(second.get('one').length, 1);
  fs.writeFileSync(path.join(project, 'two.jsonl'), '{}\n');
  const third = await buildTranscriptFileIndex(root);
  assert.ok(third.get('two'), '新增转录文件必须让指纹失效并重建索引');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'transcript-file-index.js'), 'utf8'),
    /const INDEX_CACHE_TTL_MS = 30000;/);
});

test('daemon 冷路径：体积缓存按活动/失效键、空闲预热排在监听之后且不抢启动', () => {
  assert.match(daemonSource, /const SESSION_SIZE_VISIBLE_TTL = 24 \* 60 \* 60 \* 1000;/,
    '可见会话体积缓存不再依赖 10 分钟固定 TTL');
  assert.match(daemonSource, /activeAfterCache = entry && activityById && Number\(activityById\.get\(id\) \|\| 0\) > Number\(entry\.at \|\| 0\)/,
    '新活动仍强制重算体积');
  assert.match(daemonSource, /sessionSizeInFlight\.get\(id\)/, '并发请求按 id 共享 in-flight 扫描');
  assert.match(daemonSource, /function prewarmSessionsColdPath\(\)/);
  const listenAt = daemonSource.indexOf('startServer();');
  const scheduleCallAt = daemonSource.lastIndexOf('scheduleSessionsColdPrewarm();');
  assert.ok(listenAt > 0 && scheduleCallAt > listenAt, '预热必须在监听启动之后调度');
  assert.match(daemonSource, /if \(!startupDeferredCompleted\) \{[\s\S]{0,160}setTimeout\(attempt, 800\)/,
    '延迟初始化未完成时预热只延后重试，不抢启动');
  assert.ok(daemonSource.includes('prewarmSessionsColdPath().catch(() => {});'),
    '预热任务失败不能影响守护进程');
  // 写入/删除失效必须存在，保证切号/删除/同步/恢复后的数据立即反映。
  const route = daemonSource.slice(daemonSource.indexOf("if (req.method === 'GET' && p === '/api/sessions') {"),
    daemonSource.indexOf("if (req.method === 'GET' && p === '/api/sessions/workspaces')"));
  assert.match(route, /sessionsListResponseCache\.key === sessionsCacheKey/);
  assert.match(daemonSource, /function bumpSessionListRevision\(\) \{[\s\S]{0,120}sessionsListResponseCache = null;/);
  assert.match(daemonSource, /function invalidateSessionSize\(id\) \{/);
  assert.ok(daemonSource.includes('try { invalidateSessionSize(id); } catch (_) {}'), '删除收口必须清体积缓存');
});
