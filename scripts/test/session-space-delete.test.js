'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const crypto = require('node:crypto');

const daemonSource = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8');
const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8');
const START = 'async function deleteSessionSpaceWithSessions(spaceIdInput, uidInput, options = {}) {';
const END = '\nasync function insertCopiedSession(';

function makeHarness(options = {}) {
  const start = daemonSource.indexOf(START);
  const end = daemonSource.indexOf(END, start);
  assert.ok(start > 0 && end > start, '删除分组函数必须可定位');
  const state = {
    space: options.space === undefined ? { id: 'space-1', user_id: 'u1', name: '课程学习' } : options.space,
    sessions: options.sessions === undefined ? [{ id: 's1', user_id: 'u1', space_id: 'space-1' }, { id: 's2', user_id: 'u1', space_id: 'space-1' }] : options.sessions,
    runs: [], deleted: null, released: false, invalidated: 0, bumped: 0, logs: [],
    active: true,
  };
  const sandbox = {
    Date, Number, String, Object, Array, Set, Map, JSON, Error, Promise, Math, console, crypto,
    codeBuddyFiles: false, PROFILE: { capabilities: { sidebarGroups: true } },
    sessionListRevision: 7,
    log: (line) => state.logs.push(String(line)),
    probeSpacesColumns: async () => new Set(['id', 'user_id', 'deleted_at', 'updated_at']),
    probeSessionSpaceColumn: async () => true,
    sessionHasColumn: async () => true,
    sqliteQuery: async (sql, params) => {
      if (/FROM spaces WHERE id = \? AND/.test(sql)) {
        if (!state.space || !state.active) return [];
        if (params && params[0] && params[0] !== state.space.id) return [];
        return [state.space];
      }
      if (/SELECT deleted_at FROM spaces/.test(sql)) return state.active ? [{ deleted_at: 0 }] : [{ deleted_at: state.deletedAt }];
      if (/sqlite_schema/.test(sql)) return [{ name: 'automations' }];
      if (/PRAGMA table_info\(automations\)/.test(sql)) return [{ name: 'space_id' }];
      return [];
    },
    sqliteRun: async (sql, params) => {
      state.runs.push({ sql, params });
      if (/UPDATE automations/.test(sql)) return { changes: 1 };
      if (/UPDATE spaces SET deleted_at/.test(sql)) {
        const stamp = params[0];
        if (!state.active) return { changes: 0 };
        state.active = false; state.deletedAt = stamp;
        return { changes: 1 };
      }
      return { changes: 0 };
    },
    queryRawRows: async () => state.sessions,
    workspaceKeyOf: (value) => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(),
    assertAccountSwitchIdle: async () => () => { state.released = true; },
    sessionAccountResolver: () => ({ raw: (value) => value, identity: options.identity || ((value) => value), assertUnambiguous: (value) => value }),
    currentAccount: () => ({ uid: 'u1' }),
    assertSessionAccountIdentity: (uid) => uid,
    resolveDeleteScope: async (ids) => ({ rows: state.sessions.filter((row) => ids.includes(row.id)), kept: [] }),
    sessionDataPreflight: async () => ({ ok: true }),
    sessionPreflightErrorMessage: () => '会话数据尚未就绪',
    deleteSessionCopiesTransactional: async (rows) => { state.deleted = rows; return { deleted: rows.length, filesRemoved: rows.length ? 2 : 0 }; },
    refreshAfterSessionDeletion: async () => {},
    invalidateSpaceIndexCache: () => { state.invalidated += 1; },
    bumpSessionListRevision: () => { state.bumped += 1; return 8; },
    redactDiagnosticText: (value) => String(value).slice(0, 80),
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + '\nthis.deleteSessionSpaceWithSessions = deleteSessionSpaceWithSessions;', sandbox);
  return { sandbox, state };
}

test('删除非空分组：删除分组与其中会话，不触碰本地目录', async () => {
  const h = makeHarness();
  const preview = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { preview: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preview, true);
  assert.equal(preview.body.total, 2);
  assert.equal(preview.body.accounts, 1);
  assert.equal(typeof preview.body.previewToken, 'string');
  assert.equal(h.state.deleted, null, '预览不得执行会话删除');
  assert.equal(h.state.runs.length, 0, '预览不得写库');
  const out = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { previewToken: preview.body.previewToken });
  assert.equal(out.status, 200);
  assert.equal(out.body.deletedSessions, 2);
  assert.equal(out.body.filesRemoved, 2);
  assert.equal(h.state.deleted.length, 2, '删除该空间下全部会话');
  const update = h.state.runs.find((item) => /UPDATE spaces SET deleted_at/.test(item.sql));
  assert.ok(update, '写官方 deleted_at 软删空间');
  assert.match(update.sql, /deleted_at IS NULL OR deleted_at < 0/);
  assert.ok(Number(update.params[0]) > 0);
  assert.equal(h.state.invalidated, 1);
  assert.ok(h.state.bumped >= 1);
  assert.equal(h.state.released, true);
  assert.ok(h.state.logs.some((line) => line.includes('已删除分组')));
});

test('删除空分组：不调用会话删除，仍软删分组', async () => {
  const h = makeHarness({ sessions: [] });
  const preview = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { preview: true });
  assert.equal(preview.body.total, 0);
  const out = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { previewToken: preview.body.previewToken });
  assert.equal(out.status, 200);
  assert.equal(out.body.deletedSessions, 0);
  assert.equal(h.state.deleted, null, '空分组不触发会话删除');
  assert.ok(h.state.runs.some((item) => /UPDATE spaces SET deleted_at/.test(item.sql)));
});

test('正式删除必须带与当前范围匹配的 previewToken，缺 token 400、范围变化 409，且不写库', async () => {
  const h = makeHarness();
  const missing = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1');
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'INVALID_SPACE_DELETE_REQUEST');
  assert.equal(h.state.runs.length, 0);
  const preview = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { preview: true });
  const changed = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { previewToken: preview.body.previewToken + '-stale' });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.code, 'SPACE_PREVIEW_CHANGED');
  assert.equal(h.state.runs.length, 0);
  assert.equal(h.state.deleted, null);
  const confirmed = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { previewToken: preview.body.previewToken });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.deleted, true);
});

test('企业号分组归属：spaces.user_id 为规范化身份时按 resolver.identity 比较', async () => {
  const h = makeHarness({
    space: { id: 'space-1', user_id: 'wdent_enterprise', name: '企业空间' },
    sessions: [{ id: 's1', user_id: 'wdent_enterprise', space_id: 'space-1' }],
    identity: (value) => (value === 'raw-enterprise-uid' ? 'wdent_enterprise' : value),
  });
  const preview = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'raw-enterprise-uid', { preview: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.total, 1);
  const out = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'raw-enterprise-uid', { previewToken: preview.body.previewToken });
  assert.equal(out.status, 200);
  assert.equal(out.body.deleted, true);
});

test('分组归属不符与参数校验错误返回 409/400 且不写库', async () => {
  const owner = makeHarness({ space: { id: 'space-1', user_id: 'u2', name: '别人的' } });
  const mismatch = await owner.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1');
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.code, 'SPACE_OWNER_MISMATCH');
  assert.equal(owner.state.runs.length, 0);

  const bad = makeHarness();
  assert.equal((await bad.sandbox.deleteSessionSpaceWithSessions('-1', 'u1')).status, 400);
  assert.equal((await bad.sandbox.deleteSessionSpaceWithSessions('', 'u1')).status, 400);
  const missing = makeHarness({ space: null });
  assert.equal((await missing.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1')).status, 404);
});

test('面板入口与路由：空间组渲染分组删除按钮并携带分组 id', () => {
  assert.ok(daemonSource.includes("p === '/api/session-spaces/delete'"));
  assert.ok(daemonSource.includes('deleteSessionSpaceWithSessions(spaceDeleteBody.spaceId, spaceDeleteBody.uid, {'));
  assert.ok(injectSource.includes('data-sess-part="space-delete"'));
  assert.ok(injectSource.includes('data-space-id="'));
  assert.ok(injectSource.includes('/api/session-spaces/delete'));
  assert.ok(injectSource.includes('不会删除电脑里的文件夹'));
  assert.ok(injectSource.includes('refreshSpaces: true'));
  assert.ok(injectSource.includes('refreshSpaces=1'));
});

test('删除分组同时覆盖按目录回退归组的旧会话，且不误删其他账号同目录会话', async () => {
  const h = makeHarness({
    space: { id: 'space-1', user_id: 'u1', name: '项目', primary_folder_path: '/proj/a' },
    sessions: [
      { id: 's1', user_id: '', space_id: '', cwd: '/proj/a' },
      { id: 's2', user_id: 'u1', space_id: '', cwd: '/proj/a' },
      { id: 's3', user_id: 'u2', space_id: '', cwd: '/proj/a' },
      { id: 's4', user_id: 'u1', space_id: 'space-1', cwd: '/other' },
    ],
  });
  const preview = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { preview: true });
  assert.equal(preview.status, 200);
  const out = await h.sandbox.deleteSessionSpaceWithSessions('space-1', 'u1', { previewToken: preview.body.previewToken });
  assert.equal(out.status, 200);
  assert.deepEqual(h.state.deleted.map((row) => row.id).sort(), ['s1', 's2', 's4'], '按目录反查只处理本账号与无归属旧会话，direct space_id 一并删除');
});
