'use strict';

// 品牌改名（WorkDaddy → WorkBabby）后的旧数据/旧协议兼容：读双值、写新值并清理旧键。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const automation = require('../automation.js');
const sync = require('../automation-account-sync.js');
const compatibility = require('../automation-compatibility.js');
const { previewPackage, PACKAGE_KIND, LEGACY_PACKAGE_KIND } = require('../automation-packages.js');
const { createTaskState } = require('../automation-runtime.js');
const transfer = require('../automation-transfer.js');
const { createAutomationDiscovery, DISCOVERY_MARKER, LEGACY_DISCOVERY_MARKER } = require('../automation-discovery.js');
const { actorHeadersFor } = require('../automation-likes.js');
const { createCodeBuddyFiles } = require('../codebuddy-files.js');

const { readAutomations, writeAutomations, validateTask } = automation;
const ACCOUNT_SCOPE_KEY = 'x-workbabby-account-uids';
const LEGACY_ACCOUNT_SCOPE_KEY = 'x-workdaddy-account-uids';

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function minimalTask(extra = {}) {
  return {
    schemaVersion: 3, id: 'legacy_task', name: 'legacy', enabled: true,
    trigger: { type: 'manual' }, schedule: { type: 'manual' }, steps: [], ...extra,
  };
}

function legacyPackage(overrides = {}) {
  return {
    kind: LEGACY_PACKAGE_KIND, formatVersion: 1, id: 'org.example.legacy-task', version: '1.0.0', name: 'Legacy package',
    requires: { minWorkDaddyVersion: '5.2.0', taskSchemaVersion: 3, capabilities: [] },
    task: minimalTask({ id: undefined }),
    ...overrides,
  };
}

test('账号范围兼容旧键：读取旧键、写入新键并删除旧键，旧键 [] 仍是显式全局', (t) => {
  const legacyScoped = { id: 't1', [LEGACY_ACCOUNT_SCOPE_KEY]: ['uid-a'] };
  const legacyGlobal = { id: 't2', [LEGACY_ACCOUNT_SCOPE_KEY]: [] };
  assert.deepEqual([
    sync.taskAccountUids(legacyScoped), sync.taskAccountScopeKind(legacyScoped), sync.taskAccountScopeKind(legacyGlobal),
    sync.isExplicitGlobalTask(legacyGlobal), sync.taskVisibleToAccount(legacyScoped, 'uid-a'),
  ], [['uid-a'], 'scoped', 'global', true, true]);
  assert.equal(sync.taskVisibleToAccount(legacyScoped, 'uid-b'), false, '旧键限定账号不能被当成全局泄露给其它账号');
  assert.equal(sync.isExplicitGlobalTask(legacyScoped), false);

  const synced = sync.scopeTaskToAccount(legacyScoped, 'uid-b');
  assert.deepEqual(synced[ACCOUNT_SCOPE_KEY], ['uid-a', 'uid-b']);
  assert.equal(Object.prototype.hasOwnProperty.call(synced, LEGACY_ACCOUNT_SCOPE_KEY), false);
  const unchanged = sync.scopeTaskToAccount(legacyScoped, 'uid-a');
  assert.equal(Object.prototype.hasOwnProperty.call(unchanged, LEGACY_ACCOUNT_SCOPE_KEY), false, '已包含目标账号时也清理旧键');
  assert.deepEqual(unchanged[ACCOUNT_SCOPE_KEY], ['uid-a']);

  // 更新已有旧任务且未传范围：保留原范围并迁移到新键。
  const saved = sync.applyTaskAccountScopeForSave(minimalTask(), legacyScoped, 'uid-z', { provided: false, uids: [] });
  assert.deepEqual(saved[ACCOUNT_SCOPE_KEY], ['uid-a']);
  assert.equal(Object.prototype.hasOwnProperty.call(saved, LEGACY_ACCOUNT_SCOPE_KEY), false);
  const explicit = sync.applyTaskAccountScopeForSave(minimalTask({ [LEGACY_ACCOUNT_SCOPE_KEY]: ['uid-a'] }), legacyScoped, 'uid-z', { provided: true, uids: ['uid-q'] });
  assert.deepEqual(explicit[ACCOUNT_SCOPE_KEY], ['uid-q']);
  assert.equal(Object.prototype.hasOwnProperty.call(explicit, LEGACY_ACCOUNT_SCOPE_KEY), false);
  const legacyExplicitGlobal = sync.applyTaskAccountScopeForSave(minimalTask(), legacyGlobal, 'uid-z', { provided: false, uids: [] });
  assert.deepEqual(legacyExplicitGlobal[ACCOUNT_SCOPE_KEY], []);
  assert.equal(Object.prototype.hasOwnProperty.call(legacyExplicitGlobal, LEGACY_ACCOUNT_SCOPE_KEY), false);

  // 新键优先于旧键。
  assert.deepEqual(sync.taskAccountUids({ [ACCOUNT_SCOPE_KEY]: ['uid-new'], [LEGACY_ACCOUNT_SCOPE_KEY]: ['uid-old'] }), ['uid-new']);

  const dataDir = tempDir(t, 'workbabby-legacy-scope-');
  writeAutomations(dataDir, [
    minimalTask({ id: 'legacy_a', schedule: { type: 'daily', time: '09:00' }, [LEGACY_ACCOUNT_SCOPE_KEY]: ['uid-a'] }),
    minimalTask({ id: 'modern', schedule: { type: 'daily', time: '08:00' }, [ACCOUNT_SCOPE_KEY]: ['uid-a'] }),
  ]);
  assert.equal(sync.syncAutomationsToAccount(dataDir, 'uid-a', 'uid-b').copied, 2);
  const byId = new Map(readAutomations(dataDir).map((task) => [task.id, task]));
  assert.deepEqual(byId.get('legacy_a')[ACCOUNT_SCOPE_KEY], ['uid-a', 'uid-b']);
  assert.equal(Object.prototype.hasOwnProperty.call(byId.get('legacy_a'), LEGACY_ACCOUNT_SCOPE_KEY), false);
});

test('兼容要求同时接受新旧最低版本键，保留旧包/旧任务校验', () => {
  const oldRequires = { minWorkDaddyVersion: '5.2.0', taskSchemaVersion: 3, capabilities: [] };
  assert.equal(compatibility.validateRequirements(oldRequires), oldRequires, '返回原对象不篡改 requires');
  assert.deepEqual(compatibility.assessRequirements(oldRequires, { version: '5.1.9' }), [{ code: 'workbabby_version', required: '5.2.0' }]);
  assert.deepEqual(compatibility.assessRequirements(oldRequires, { version: '5.2.0' }), []);
  const newRequires = { minWorkBabbyVersion: '5.2.0.26', taskSchemaVersion: 3, capabilities: [] };
  assert.deepEqual(compatibility.assessRequirements(newRequires, { version: '5.2.0.25' }), [{ code: 'workbabby_version', required: '5.2.0.26' }]);
  // 两键都存在时都必须合法，且以新键为准。
  assert.throws(() => compatibility.validateRequirements({ minWorkBabbyVersion: '5.2.0', minWorkDaddyVersion: 'bad', taskSchemaVersion: 3, capabilities: [] }), /Expected a stable version/);
  assert.throws(() => compatibility.validateRequirements({ minWorkBabbyVersion: 'bad', minWorkDaddyVersion: '5.2.0', taskSchemaVersion: 3, capabilities: [] }), /Expected a stable version/);
  assert.deepEqual(
    compatibility.assessRequirements({ minWorkBabbyVersion: '5.3.0', minWorkDaddyVersion: '5.0.0', taskSchemaVersion: 3, capabilities: [] }, { version: '5.2.0' }),
    [{ code: 'workbabby_version', required: '5.3.0' }],
  );
  assert.deepEqual(compatibility.assessRequirements({ minWorkBabbyVersion: '5.2.0', minWorkDaddyVersion: '5.0.0', taskSchemaVersion: 3, capabilities: [] }, { version: '5.2.1' }), []);
  assert.throws(() => compatibility.validateRequirements({ minWorkDaddyVersion: '5.2.0', unsupportedKey: true, taskSchemaVersion: 3, capabilities: [] }), /Unsupported requirement: unsupportedKey/);
  assert.throws(() => compatibility.validateRequirements({ taskSchemaVersion: 3, capabilities: [] }), /Expected a stable version/);
});

test('任务包预检接受旧 kind，未知 kind 仍拒绝，新 kind 正常', () => {
  const runtime = { version: '5.2.0.26' };
  const legacy = previewPackage(legacyPackage(), { runtime });
  assert.deepEqual([legacy.compatible, legacy.kind, legacy.package && legacy.package.id], [true, 'package', 'org.example.legacy-task']);
  const modern = previewPackage(legacyPackage({ kind: PACKAGE_KIND }), { runtime });
  assert.equal(modern.compatible, true);
  const unknown = previewPackage(legacyPackage({ kind: 'other.automation-package' }), { runtime });
  assert.deepEqual([unknown.compatible, unknown.issues.map((issue) => issue.code)], [false, ['unsupported_package_kind']]);
  const newRequires = previewPackage(legacyPackage({ requires: { minWorkBabbyVersion: '5.2.0', taskSchemaVersion: 3, capabilities: [] } }), { runtime });
  assert.equal(newRequires.compatible, true);
});

test('状态存储同时读取新旧 v2 marker，过期删除，新写入使用新 marker', async () => {
  let storage = {
    [JSON.stringify(['v2', 'task-1', 'task', '', 'legacy-live'])]: { __workdaddyAutomationStateV2: true, value: 'old-value', expiresAt: 5000 },
    [JSON.stringify(['v2', 'task-1', 'task', '', 'legacy-expired'])]: { __workdaddyAutomationStateV2: true, value: 'stale', expiresAt: 500 },
    [JSON.stringify(['v2', 'task-1', 'task', '', 'plain'])]: 'raw-value',
  };
  let currentNow = 1000;
  const state = createTaskState('task-1', () => storage, (value) => { storage = value; }, () => currentNow);
  assert.equal(await state.get('task', '', 'legacy-live'), 'old-value');
  assert.equal(await state.get('task', '', 'legacy-expired'), undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(storage, JSON.stringify(['v2', 'task-1', 'task', '', 'legacy-expired'])), false, '过期旧条目被删除');
  assert.equal(await state.get('task', '', 'plain'), 'raw-value');
  await state.set('task', '', 'fresh', 'new-value', { ttlMs: 500 });
  const fresh = storage[JSON.stringify(['v2', 'task-1', 'task', '', 'fresh'])];
  assert.deepEqual(fresh, { __workbabbyAutomationStateV2: true, value: 'new-value', expiresAt: 1500 });
  assert.equal(await state.get('task', '', 'fresh'), 'new-value');
  currentNow = 1600;
  assert.equal(await state.get('task', '', 'fresh'), undefined);
});

test('导入标记兼容旧键：旧任务可被 replaceExisting 识别，新导入对象不残留旧键', (t) => {
  const dir = tempDir(t, 'workbabby-legacy-transfer-');
  const content = JSON.stringify(legacyPackage());
  const payload = { content, encoding: 'utf8' };
  const preview = transfer.previewImport(payload, [], { version: '5.2.0.26' });
  assert.equal(preview.entries[0].compatible, true);
  const marker = preview.entries[0].task['x-workbabby-import'];
  assert.deepEqual([marker.packageId, marker.packageVersion], ['org.example.legacy-task', '1.0.0']);
  assert.equal(Object.prototype.hasOwnProperty.call(preview.entries[0].task, 'x-workdaddy-import'), false);

  const existing = validateTask(minimalTask({
    id: 'local_legacy_id', name: 'imported earlier',
    'x-workdaddy-import': { kind: 'local-file', packageId: 'org.example.legacy-task', packageVersion: '0.9.0', sha256: 'a'.repeat(64) },
  }));
  writeAutomations(dir, [existing]);
  const result = transfer.importTasks(dir, { content, encoding: 'utf8', selected: ['0'], replaceExisting: true }, { version: '5.2.0.26' });
  assert.deepEqual([result.imported, result.replaced, result.skipped], [0, 1, 0]);
  const tasks = readAutomations(dir);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, 'local_legacy_id', '替换时保留原有本地运行 ID');
  assert.equal(tasks[0]['x-workbabby-import'].packageId, 'org.example.legacy-task');
  assert.equal(Object.prototype.hasOwnProperty.call(tasks[0], 'x-workdaddy-import'), false);

  // 不带 replaceExisting 时旧键任务不被覆盖，作为新任务导入。
  const added = transfer.importTasks(dir, { content, encoding: 'utf8', selected: ['0'] }, { version: '5.2.0.26' });
  assert.deepEqual([added.imported, added.replaced], [1, 0]);
});

test('仓库发现默认同时搜索新旧关键词并去重合并，显式 marker 只搜指定关键词', async (t) => {
  const dir = tempDir(t, 'workbabby-legacy-discovery-');
  const requested = [];
  const fakeResponse = (payload) => ({
    ok: true, status: 200, url: '', headers: { get: () => null },
    arrayBuffer: async () => Buffer.from(JSON.stringify(payload)),
  });
  const fetchImpl = async (url) => {
    requested.push(String(url));
    const target = new URL(url);
    if (target.hostname === 'api.github.com' && target.pathname === '/search/repositories') {
      const q = target.searchParams.get('q') || '';
      const fullName = q.startsWith('WorkBabby') ? 'owner/new-repo' : 'owner/old-repo';
      return fakeResponse({
        total_count: 1,
        items: [{
          full_name: fullName, html_url: 'https://github.com/' + fullName,
          description: q.replace(' in:description', '') + ' tasks', stargazers_count: 1, pushed_at: '2026-01-01T00:00:00Z', default_branch: 'main',
        }],
      });
    }
    if (target.hostname === 'so.gitee.com') {
      const q = target.searchParams.get('q') || '';
      const fullName = q === 'workbabbyautomationrepository' ? 'owner/new-gitee' : 'owner/old-gitee';
      const marker = q === 'workbabbyautomationrepository' ? DISCOVERY_MARKER : LEGACY_DISCOVERY_MARKER;
      return fakeResponse({
        hits: { total: { value: 1, relation: 'eq' }, hits: [{ fields: {
          title: [fullName], url: ['https://gitee.com/' + fullName], description: [marker + ' tasks'],
          'count.star': [2], last_push_at: ['2026-01-01T00:00:00Z'],
        } }] },
      });
    }
    if (target.hostname === 'api.github.com') return fakeResponse([]);
    if (target.hostname === 'gitee.com') return fakeResponse([]);
    if (target.hostname === 'raw.githubusercontent.com' || target.hostname === 'raw.giteeusercontent.com') {
      return { ok: true, status: 200, url: '', headers: { get: () => null }, arrayBuffer: async () => Buffer.from('{}') };
    }
    throw new Error('unexpected url ' + url);
  };
  const discovery = createAutomationDiscovery({ dataDir: dir, fetchImpl, now: () => 1000, runtime: { version: '5.2.0.26' } });
  const catalog = await discovery.getCatalog({ force: true });
  const githubQueries = requested.filter((url) => url.includes('api.github.com/search/repositories')).map((url) => new URL(url).searchParams.get('q'));
  assert.ok(githubQueries.includes(DISCOVERY_MARKER + ' in:description'));
  assert.ok(githubQueries.includes(LEGACY_DISCOVERY_MARKER + ' in:description'));
  const giteeQueries = requested.filter((url) => url.includes('so.gitee.com')).map((url) => new URL(url).searchParams.get('q'));
  assert.ok(giteeQueries.includes(DISCOVERY_MARKER.toLowerCase()));
  assert.ok(giteeQueries.includes(LEGACY_DISCOVERY_MARKER.toLowerCase()));
  assert.ok(Array.isArray(catalog.tasks));

  const customRequests = [];
  const custom = createAutomationDiscovery({
    dataDir: tempDir(t, 'workbabby-legacy-discovery-custom-'), now: () => 1000, marker: 'CustomMarker',
    fetchImpl: async (url) => {
      customRequests.push(String(url));
      if (String(url).includes('/search/repositories')) return fakeResponse({ total_count: 0, items: [] });
      return fakeResponse({ hits: { total: { value: 0, relation: 'eq' }, hits: [] } });
    },
  });
  await custom.getCatalog({ force: true });
  const customGithub = customRequests.filter((url) => url.includes('/search/repositories')).map((url) => new URL(url).searchParams.get('q'));
  assert.deepEqual(customGithub, ['CustomMarker in:description'], '显式 marker 保持只搜自定义关键词');
  const customGitee = customRequests.filter((url) => url.includes('so.gitee.com')).map((url) => new URL(url).searchParams.get('q'));
  assert.deepEqual(customGitee, ['custommarker']);
});

test('收藏 actor 头同时发送新旧头名且取值一致', () => {
  assert.deepEqual(actorHeadersFor(() => 'Actor-A'), { 'X-WorkBabby-Actor': 'actor-a', 'X-WorkDaddy-Actor': 'actor-a' });
  assert.deepEqual(actorHeadersFor(() => ''), {});
});

test('旧品牌迁移 journal 优先恢复清理，完成后自然切换到新文件名', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codebabby-legacy-journal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createCodeBuddyFiles({ root, sync: {} });
  const newJournal = path.join(root, '.codebabby-migration.json');
  const legacyJournal = path.join(root, '.codedaddy-migration.json');
  const record = {
    id: 'legacy_one', outcome: 'not_committed',
    before: { id: 'legacy_one', userId: 'old', cwd: path.join(root, 'workspace') },
    after: { id: 'legacy_one', userId: 'new', cwd: path.join(root, 'workspace') },
    metadata: null, sourceIndexExisted: false, targetPublished: false, moves: [],
  };
  fs.writeFileSync(legacyJournal, JSON.stringify({ version: 1, records: [record] }));
  assert.equal(files.journalPath, legacyJournal, '旧 journal 存在时继续读写旧文件');
  assert.equal(files.inspectMigration().outcomes[0].status, 'not_committed');
  const recovered = await files.recoverMigrations();
  assert.equal(recovered.recovered, 1);
  assert.equal(fs.existsSync(legacyJournal), false, '旧 journal 恢复后被清理');
  assert.equal(files.journalPath, newJournal, '旧文件清理后切回新默认路径');
  // 新旧同时存在时优先新文件。
  fs.writeFileSync(legacyJournal, JSON.stringify({ version: 1, records: [record] }));
  fs.writeFileSync(newJournal, JSON.stringify({ version: 1, records: [record] }));
  assert.equal(files.journalPath, newJournal);
});

test('旧品牌冲突归档目录可被识别并回收空批次', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codebabby-legacy-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createCodeBuddyFiles({ root, sync: {} });
  const legacyBatch = path.join(root, '.codedaddy-pool-conflicts', 'batch-abc123');
  fs.mkdirSync(legacyBatch, { recursive: true });
  fs.writeFileSync(path.join(legacyBatch, 'manifest.json'), JSON.stringify({ version: 1, entries: [] }));
  assert.equal(files.conflictArchivePath(), path.join(root, '.codedaddy-pool-conflicts'));
  const newBatch = path.join(root, '.codebabby-pool-conflicts', 'batch-def456');
  fs.mkdirSync(newBatch, { recursive: true });
  assert.equal(files.conflictArchivePath(), path.join(root, '.codebabby-pool-conflicts'), '新旧并存优先新目录');
  // 旧 journal 记录旧归档路径，恢复完成后应清理空批次。
  const record = {
    id: 'legacy_one', outcome: 'not_committed',
    before: { id: 'legacy_one', userId: 'old', cwd: path.join(root, 'workspace') },
    after: { id: 'legacy_one', userId: 'new', cwd: path.join(root, 'workspace') },
    metadata: null, sourceIndexExisted: false, targetPublished: false, moves: [],
  };
  fs.writeFileSync(files.journalPath, JSON.stringify({ version: 1, records: [record], archive: '.codedaddy-pool-conflicts/batch-abc123' }));
  await files.recoverMigrations();
  assert.equal(fs.existsSync(legacyBatch), false, '旧归档空批次被回收');
  assert.equal(fs.existsSync(path.join(root, '.codedaddy-pool-conflicts')), true, '旧归档根目录保留');
  // 含用户文件的旧归档不回收。
  fs.mkdirSync(legacyBatch, { recursive: true });
  fs.writeFileSync(path.join(legacyBatch, 'manifest.json'), JSON.stringify({ version: 1, entries: [] }));
  fs.writeFileSync(path.join(legacyBatch, 'keep.txt'), 'user data');
  fs.writeFileSync(files.journalPath, JSON.stringify({ version: 1, records: [record], archive: '.codedaddy-pool-conflicts/batch-abc123' }));
  await files.recoverMigrations();
  assert.equal(fs.existsSync(path.join(legacyBatch, 'keep.txt')), true);
  // 非法路径不回收。
  assert.equal(fs.existsSync(newBatch), true);
});
