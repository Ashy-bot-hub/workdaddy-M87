'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const {
  cloudSessionLedgerFile,
  recordCloudSession,
  listCloudSessions,
  deleteCloudSession,
  markCloudSessionCleanupFailure,
  pruneCloudSessions,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_AGE_DAYS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
} = require('../cloud-session-ledger.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wd-cloud-ledger-'));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

function entry(overrides = {}) {
  return {
    accountUid: 'uid-a',
    conversationId: 'conv-1',
    sessionId: 'sess-1',
    model: 'model-x',
    stopReason: 'stop',
    taskId: 'task-1',
    runId: 'run-1',
    ...overrides,
  };
}

test('账本路径固定为 dataDir/cloud-sessions.json，默认上限 500 条 / 90 天', () => {
  const dir = tempDir();
  try {
    assert.equal(cloudSessionLedgerFile(dir), path.join(dir, 'cloud-sessions.json'));
    assert.equal(DEFAULT_MAX_ENTRIES, 500);
    assert.equal(DEFAULT_MAX_AGE_DAYS, 90);
  } finally { cleanup(dir); }
});

test('记录规范化并生成稳定 id，绝不写入凭据字段', () => {
  const dir = tempDir();
  try {
    const record = recordCloudSession(dir, entry({
      token: 'secret-token',
      accessToken: 'secret-access',
      link: 'https://example.com/share?token=abc',
      authorization: 'Bearer secret',
      cookie: 'sid=secret',
      extra: { nested: 'secret' },
    }));
    assert.ok(record);
    assert.equal(record.id, 'uid-a:conv-1');
    assert.equal(record.accountUid, 'uid-a');
    assert.equal(record.conversationId, 'conv-1');
    assert.equal(record.model, 'model-x');
    assert.equal(record.stopReason, 'stop');
    assert.equal(typeof record.createdAt, 'number');
    assert.ok(record.createdAt > 0);
    for (const key of ['token', 'accessToken', 'link', 'authorization', 'cookie', 'extra']) {
      assert.equal(Object.prototype.hasOwnProperty.call(record, key), false, key);
    }
    const raw = fs.readFileSync(cloudSessionLedgerFile(dir), 'utf8');
    assert.equal(raw.includes('secret'), false);
    assert.ok(raw.includes('uid-a:conv-1'));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(cloudSessionLedgerFile(dir)).mode & 0o777, 0o600);
    }
  } finally { cleanup(dir); }
});

test('重复记录幂等：不新增条目、不重置 createdAt，后续非空字段可补齐', () => {
  const dir = tempDir();
  try {
    const firstAt = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const first = recordCloudSession(dir, entry({ createdAt: firstAt, stopReason: '' }));
    assert.equal(first.stopReason, '');
    const second = recordCloudSession(dir, entry({ createdAt: firstAt + 999999, stopReason: 'stop' }));
    assert.equal(second.id, first.id);
    assert.equal(second.createdAt, first.createdAt);
    assert.equal(second.stopReason, 'stop');
    const list = listCloudSessions(dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].stopReason, 'stop');
    assert.equal(list[0].createdAt, firstAt);
  } finally { cleanup(dir); }
});

test('缺少 conversationId 时回退到 sessionId / taskId / runId，完全无标识不落盘', () => {
  const dir = tempDir();
  try {
    const bySession = recordCloudSession(dir, entry({ conversationId: '', sessionId: 'sess-9' }));
    assert.equal(bySession.id, 'uid-a:sess-9');
    const byTask = recordCloudSession(dir, entry({ conversationId: '', sessionId: '', taskId: 'task-9' }));
    assert.equal(byTask.id, 'uid-a:task-9');
    const byRun = recordCloudSession(dir, entry({ conversationId: '', sessionId: '', taskId: '', runId: 'run-9' }));
    assert.equal(byRun.id, 'uid-a:run-9');
    const invalid = recordCloudSession(dir, { accountUid: 'uid-a', model: 'model-x' });
    assert.equal(invalid, null);
    assert.equal(listCloudSessions(dir).length, 3);
  } finally { cleanup(dir); }
});

test('列表按 createdAt 倒序，uid 非空时按 accountUid 过滤', () => {
  const dir = tempDir();
  try {
    const now = Date.now();
    recordCloudSession(dir, entry({ conversationId: 'c1', accountUid: 'u1', createdAt: now - 3000 }));
    recordCloudSession(dir, entry({ conversationId: 'c2', accountUid: 'u2', createdAt: now - 1000 }));
    recordCloudSession(dir, entry({ conversationId: 'c3', accountUid: 'u1', createdAt: now - 2000 }));
    assert.deepEqual(listCloudSessions(dir).map((r) => r.id), ['u2:c2', 'u1:c3', 'u1:c1']);
    assert.deepEqual(listCloudSessions(dir, 'u1').map((r) => r.id), ['u1:c3', 'u1:c1']);
    assert.deepEqual(listCloudSessions(dir, 'u-missing'), []);
  } finally { cleanup(dir); }
});

test('删除只移除账本条目，不存在时返回 removed:false', () => {
  const dir = tempDir();
  try {
    recordCloudSession(dir, entry({ conversationId: 'c1' }));
    recordCloudSession(dir, entry({ conversationId: 'c2' }));
    assert.deepEqual(deleteCloudSession(dir, 'uid-a:c1'), { removed: true });
    assert.deepEqual(deleteCloudSession(dir, 'uid-a:c1'), { removed: false });
    assert.deepEqual(listCloudSessions(dir).map((r) => r.id), ['uid-a:c2']);
    assert.equal(fs.existsSync(cloudSessionLedgerFile(dir)), true);
  } finally { cleanup(dir); }
});

test('删除写盘失败返回 error 而不是伪装成功', () => {
  const dir = tempDir();
  try {
    recordCloudSession(dir, entry({ conversationId: 'c1' }));
    const originalRename = fs.renameSync;
    fs.renameSync = () => { throw new Error('mock disk full'); };
    try {
      const result = deleteCloudSession(dir, 'uid-a:c1');
      assert.equal(result.removed, false);
      assert.match(String(result.error), /mock disk full/);
      assert.equal(listCloudSessions(dir).length, 1, '原账本条目必须保留');
    } finally { fs.renameSync = originalRename; }
  } finally { cleanup(dir); }
});

test('清理失败写入次数 最后错误与退避时间且不丢原字段', () => {
  const dir = tempDir();
  try {
    const createdAt = Date.now() - 60000;
    recordCloudSession(dir, entry({ createdAt }));
    const now = Date.now();
    const first = markCloudSessionCleanupFailure(dir, 'uid-a:conv-1', new Error('HTTP 429 rate limit'), { now, random: () => 0.5 });
    assert.equal(first.cleanupAttempts, 1);
    assert.equal(first.cleanupLastAttemptAt, now);
    assert.equal(first.cleanupNextRetryAt, now + RETRY_BASE_MS);
    assert.equal(first.cleanupLastError, 'HTTP 429 rate limit');
    assert.equal(first.createdAt, createdAt, '重试元数据不改创建时间');
    const second = markCloudSessionCleanupFailure(dir, 'uid-a:conv-1', new Error('Bearer secret-token token=abc'), { now: now + 1000, random: () => 0.5 });
    assert.equal(second.cleanupAttempts, 2);
    assert.equal(second.cleanupNextRetryAt, now + 1000 + RETRY_BASE_MS * 2, '失败次数增加退避翻倍');
    assert.doesNotMatch(second.cleanupLastError, /secret-token|token=abc/, '最后错误脱敏凭据');
    const saved = listCloudSessions(dir)[0];
    assert.equal(saved.cleanupAttempts, 2);
    assert.equal(saved.accountUid, 'uid-a');
    assert.equal(saved.conversationId, 'conv-1');
    assert.equal(markCloudSessionCleanupFailure(dir, 'missing', new Error('x')), null);
    assert.equal(markCloudSessionCleanupFailure(dir, '', new Error('x')), null);
    // 追加新记录时保留旧条目的重试元数据，退避上限封顶。
    recordCloudSession(dir, entry({ conversationId: 'c2' }));
    assert.equal(listCloudSessions(dir).find((item) => item.id === 'uid-a:conv-1').cleanupAttempts, 2);
    for (let i = 0; i < 20; i += 1) markCloudSessionCleanupFailure(dir, 'uid-a:conv-1', new Error('still failing'), { now, random: () => 0.5 });
    const capped = listCloudSessions(dir).find((item) => item.id === 'uid-a:conv-1');
    assert.equal(capped.cleanupNextRetryAt - now, RETRY_MAX_MS, '退避时间封顶');
  } finally { cleanup(dir); }
});

test('pruneCloudSessions 同时按天数与条数裁剪，返回 removed', () => {
  const dir = tempDir();
  try {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    // 直接构造含超龄条目的账本，单独验证 pruneCloudSessions 的 90 天默认裁剪。
    fs.writeFileSync(cloudSessionLedgerFile(dir), JSON.stringify({ version: 1, entries: [
      { id: 'uid-a:old', accountUid: 'uid-a', conversationId: 'old', createdAt: now - 91 * day },
      { id: 'uid-a:recent-1', accountUid: 'uid-a', conversationId: 'recent-1', createdAt: now - 2 * day },
      { id: 'uid-a:recent-2', accountUid: 'uid-a', conversationId: 'recent-2', createdAt: now - 1 * day },
    ] }), 'utf8');
    assert.equal(pruneCloudSessions(dir, { now }).removed, 1);
    assert.deepEqual(listCloudSessions(dir).map((r) => r.id), ['uid-a:recent-2', 'uid-a:recent-1']);
    assert.equal(pruneCloudSessions(dir, { maxEntries: 1, now }).removed, 1);
    assert.deepEqual(listCloudSessions(dir).map((r) => r.id), ['uid-a:recent-2']);
    assert.equal(pruneCloudSessions(dir, { maxEntries: 1, now }).removed, 0);
    // 清理失败过的条目即使超过 90 天也保留给退避重试，不静默裁掉。
    recordCloudSession(dir, entry({ conversationId: 'failed-old' }));
    markCloudSessionCleanupFailure(dir, 'uid-a:failed-old', new Error('delete failed'), { now });
    const ledgerFile = cloudSessionLedgerFile(dir);
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
    ledger.entries.find((r) => r.id === 'uid-a:failed-old').createdAt = now - 120 * day;
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger), 'utf8');
    assert.equal(pruneCloudSessions(dir, { now }).removed, 0);
    assert.ok(listCloudSessions(dir).some((r) => r.id === 'uid-a:failed-old'));
  } finally { cleanup(dir); }
});

test('记录写入不静默裁剪，维护裁剪按 pending 分桶与超龄规则执行', () => {
  const dir = tempDir();
  try {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    for (let i = 0; i < DEFAULT_MAX_ENTRIES + 10; i += 1) {
      recordCloudSession(dir, entry({ conversationId: `c-${i}`, createdAt: now - i * 1000 }));
    }
    assert.equal(listCloudSessions(dir).length, DEFAULT_MAX_ENTRIES + 10, 'recordCloudSession 不再静默裁剪');
    recordCloudSession(dir, entry({ conversationId: 'ancient', createdAt: now - 100 * day }));
    assert.equal(listCloudSessions(dir).some((r) => r.id === 'uid-a:ancient'), true, '写入时保留待维护处理');
    const pruned = pruneCloudSessions(dir, { now });
    assert.equal(pruned.removed, 161, '裁掉 1 条超龄与 160 条超出 pending 配额的旧条目');
    assert.equal(pruned.removedPending, 160, '超龄直接丢弃 1 条，pending 配额淘汰 160 条');
    assert.equal(pruned.removedBlocked, 0);
    assert.equal(listCloudSessions(dir).length, 350);
    assert.equal(listCloudSessions(dir).some((r) => r.id === 'uid-a:ancient'), false);
  } finally { cleanup(dir); }
});

test('文件缺失或损坏时读操作安全返回空数组，写操作失败不抛异常', () => {
  const dir = tempDir();
  try {
    assert.deepEqual(listCloudSessions(dir), []);
    fs.writeFileSync(cloudSessionLedgerFile(dir), '{ broken json', 'utf8');
    assert.deepEqual(listCloudSessions(dir), []);
    assert.deepEqual(deleteCloudSession(dir, 'uid-a:conv-1'), { removed: false });
    assert.equal(pruneCloudSessions(dir).removed, 0); assert.deepEqual(pruneCloudSessions(dir).dropped, []);
    // 损坏文件被下一次成功写入覆盖为合法账本。
    const record = recordCloudSession(dir, entry());
    assert.ok(record);
    assert.equal(listCloudSessions(dir).length, 1);
    // 非目录路径导致写入失败：只返回失败标记，不阻塞调用方。
    const badDir = cloudSessionLedgerFile(dir);
    assert.equal(recordCloudSession(badDir, entry()), null);
    assert.deepEqual(deleteCloudSession(badDir, 'uid-a:conv-1'), { removed: false });
    assert.equal(pruneCloudSessions(badDir).removed, 0);
  } finally { cleanup(dir); }
});

test('blocked 状态、汇总口径、后台目标规划与签名解除', () => {
  const {
    reconcileCloudCleanupState, summarizeCloudCleanup, planCloudCleanupTargets,
    forceRetryCloudSessions, MAX_BLOCKED_ENTRIES,
  } = require('../cloud-session-ledger.js');
  const dir = tempDir();
  try {
    const now = Date.now();
    recordCloudSession(dir, entry({ conversationId: 'ok', runId: 'run-a', createdAt: now - 1000 }));
    recordCloudSession(dir, entry({ conversationId: 'bad', runId: 'run-b', createdAt: now - 1000 }));
    recordCloudSession(dir, entry({ conversationId: 'auth', runId: 'run-c', createdAt: now - 1000 }));
    recordCloudSession(dir, entry({ conversationId: 'noid', runId: 'run-d', createdAt: now - 1000 }));
    markCloudSessionCleanupFailure(dir, 'uid-a:bad', new Error('HTTP 400 rejected'), { now, state: 'blocked', blockReason: 'rejected' });
    markCloudSessionCleanupFailure(dir, 'uid-a:auth', new Error('登录身份过期'), { now, state: 'blocked', blockReason: 'auth', blockSignature: 'm1:1' });
    markCloudSessionCleanupFailure(dir, 'uid-a:noid', new Error('云端会话 ID 无效'), { now, state: 'blocked', blockReason: 'invalid' });
    const bad = listCloudSessions(dir).find((item) => item.id === 'uid-a:bad');
    assert.equal(bad.cleanupState, 'blocked'); assert.equal(bad.cleanupBlockReason, 'rejected'); assert.equal(bad.cleanupNextRetryAt, 0);

    const summary = summarizeCloudCleanup(dir, now);
    assert.deepEqual([summary.pending, summary.blocked, summary.retryable], [1, 3, 3], 'invalid 不计入 retryable');
    assert.equal(summary.nextRetryAt, 0, '存在已到期条目时返回稳定的 0，避免长轮询签名抖动');
    assert.equal(summarizeCloudCleanup(dir, now + 5000).nextRetryAt, 0, '不同时刻汇总结果保持一致');

    const active = planCloudCleanupTargets(listCloudSessions(dir), { mode: 'sweep', now, activeRunIds: ['run-a'] });
    assert.deepEqual(active.map((item) => item.conversationId), [], '活动 run 保护且其它为 blocked');
    forceRetryCloudSessions(dir, { now });
    const retried = summarizeCloudCleanup(dir, now);
    assert.equal(retried.pending, 3, '可恢复 blocked 与 pending 一起回到待清理，invalid 保持阻断');
    assert.equal(retried.retryable, 3);
    const sweep = planCloudCleanupTargets(listCloudSessions(dir), { mode: 'sweep', now, activeRunIds: ['run-a'] });
    assert.deepEqual(sweep.map((item) => item.conversationId).sort(), ['auth', 'bad'], '活动 run 的条目仍被保护');

    assert.equal(reconcileCloudCleanupState(dir, { now, signatureOf: () => 'm1:1' }), 0, '签名不变不解除 auth 阻断');
    recordCloudSession(dir, entry({ conversationId: 'auth2' }));
    markCloudSessionCleanupFailure(dir, 'uid-a:auth2', new Error('x'), { now, state: 'blocked', blockReason: 'auth', blockSignature: 'm1:1' });
    // 直接改写已 blocked 条目的签名场景：重新登录后备份签名变化应自动恢复 pending。
    const raw = JSON.parse(fs.readFileSync(cloudSessionLedgerFile(dir), 'utf8'));
    raw.entries.find((item) => item.id === 'uid-a:auth').cleanupState = 'blocked';
    raw.entries.find((item) => item.id === 'uid-a:auth').cleanupBlockReason = 'auth';
    raw.entries.find((item) => item.id === 'uid-a:auth').cleanupBlockSignature = 'm1:1';
    fs.writeFileSync(cloudSessionLedgerFile(dir), JSON.stringify(raw), 'utf8');
    assert.ok(reconcileCloudCleanupState(dir, { now, signatureOf: () => 'm2:9' }) >= 1, '签名变化后解除 auth 阻断');
    assert.equal(listCloudSessions(dir).find((item) => item.id === 'uid-a:auth').cleanupState, 'pending');

    const runTargets = planCloudCleanupTargets(listCloudSessions(dir), { mode: 'run', runId: 'run-b', now });
    assert.deepEqual(runTargets.map((item) => item.conversationId), ['bad'], 'run 模式只处理本次 run 且不看过期/阻断以外的退避');
    assert.ok(MAX_BLOCKED_ENTRIES >= 100);
  } finally { cleanup(dir); }
});

test('blocked 条目独立配额，不被 pending 增长挤出', () => {
  const dir = tempDir();
  try {
    const now = Date.now();
    recordCloudSession(dir, entry({ conversationId: 'blocked-keep' }));
    markCloudSessionCleanupFailure(dir, 'uid-a:blocked-keep', new Error('x'), { now, state: 'blocked', blockReason: 'auth', blockSignature: 'm:1' });
    for (let i = 0; i < 360; i += 1) recordCloudSession(dir, entry({ conversationId: `p-${i}`, createdAt: now - i * 1000 }));
    const result = pruneCloudSessions(dir, { now });
    assert.ok(result.removed > 0, 'pending 超出配额被裁剪');
    const left = listCloudSessions(dir);
    assert.ok(left.some((item) => item.id === 'uid-a:blocked-keep'), 'blocked 不被 pending 挤出');
    assert.equal(left.filter((item) => item.cleanupState !== 'blocked').length, 350);
  } finally { cleanup(dir); }
});
