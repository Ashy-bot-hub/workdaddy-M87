'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ledger = require('../cloud-session-ledger.js');

const daemonSource = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8').replace(/^\r\n/g, '\n');
const START = '/** 用账号备份凭据删除一个云端会话，供运行结束自动清理使用。 */';
const END = '\nlet accountSwitchInProgress = false;';

function makeHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbs-cloud-sched-'));
  const deleted = [], logs = [];
  const runs = new Map();
  const scheduled = [];
  let rejected = false;
  const errorWith = (message, status, extra = {}) => Object.assign(new Error(message), { status }, extra);
  const sandbox = {
    Date, Math, Number, String, Object, Array, Promise, Set, Map, Error, JSON, console,
    DATA_DIR: dir, PROFILE: { apiHost: 'https://www.workbuddy.cn' },
    fs: { existsSync: () => true, statSync: () => ({ mtimeMs: 1, size: 2 }) },
    accountBackupFile: (uid) => 'backup-' + uid,
    readAccountBackupToken: () => ({ token: 'tk' }),
    credentialRejectionKnown: (uid) => rejected && uid === 'u4',
    recoverRejectedAccountFromLocalChain: () => false,
    apiHostForToken: (token, fallback) => fallback,
    withAccountAuthRetry: async (uid, token, run) => run(token),
    deleteGrowthCloudConversation: async (token, options) => {
      deleted.push(options.conversationId);
      if (options.conversationId === 'fail500') throw errorWith('删除云端会话接口 HTTP 500', 500);
      if (options.conversationId === 'fail401') throw errorWith('登录身份过期', 401, { expired: true });
      if (options.conversationId === 'reject400') throw errorWith('删除云端会话接口 HTTP 400', 400);
      return { ok: true, alreadyDeleted: false };
    },
    automationRuns: runs,
    listCloudSessions: ledger.listCloudSessions,
    deleteCloudSession: ledger.deleteCloudSession,
    markCloudSessionCleanupFailure: ledger.markCloudSessionCleanupFailure,
    recordCloudSession: ledger.recordCloudSession,
    reconcileCloudCleanupState: ledger.reconcileCloudCleanupState,
    summarizeCloudCleanup: ledger.summarizeCloudCleanup,
    forceRetryCloudSessions: ledger.forceRetryCloudSessions,
    planCloudCleanupTargets: ledger.planCloudCleanupTargets,
    pruneCloudSessions: ledger.pruneCloudSessions,
    log: (line) => logs.push(String(line)),
    setTimeout: (fn, ms) => { scheduled.push({ fn, ms, unref() {} }); return { unref() {} }; },
    clearTimeout: () => {},
  };
  vm.createContext(sandbox);
  const start = daemonSource.indexOf(START);
  const end = daemonSource.indexOf(END, start);
  assert.ok(start > 0 && end > start);
  vm.runInContext(daemonSource.slice(start, end) +
    '\nthis.cleanupRoutineCloudSessionsForRun = cleanupRoutineCloudSessionsForRun;' +
    '\nthis.scheduleCloudCleanup = scheduleCloudCleanup;' +
    '\nthis.forceCloudCleanupRetry = forceCloudCleanupRetry;', sandbox);
  return { dir, sandbox, deleted, logs, runs, scheduled, setRejected: (value) => { rejected = value; }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('清理调度：run 模式只处理本次 run，后台扫描保护活动 run 并尊重 blocked 状态', async () => {
  const h = makeHarness();
  try {
    const entries = [
      { id: 'u1:self', accountUid: 'u1', conversationId: 'self', runId: 'run-self' },
      { id: 'u2:other', accountUid: 'u2', conversationId: 'other', runId: 'run-other' },
      { id: 'u3:fail', accountUid: 'u3', conversationId: 'fail500', runId: 'run-old' },
      { id: 'u4:auth', accountUid: 'u4', conversationId: 'fail401', runId: 'run-old' },
      { id: 'u5:bad', accountUid: 'u5', conversationId: 'reject400', runId: 'run-old' },
    ];
    for (const item of entries) ledger.recordCloudSession(h.dir, { ...item, createdAt: Date.now() - 10 * 60 * 1000 });
    h.runs.set('run-other', { id: 'run-other', status: 'running' });

    const self = await h.sandbox.cleanupRoutineCloudSessionsForRun('run-self');
    assert.equal(self.cleaned, 1);
    assert.deepEqual(h.deleted, ['self'], 'run 模式不碰其它 run 的条目');
    assert.ok(ledger.listCloudSessions(h.dir).some((item) => item.id === 'u2:other'));

    h.setRejected(true);
    const sweep = await h.sandbox.cleanupRoutineCloudSessionsForRun('');
    assert.deepEqual(h.deleted.slice(1).sort(), ['fail500', 'reject400'], '尝试到期条目 已吊销凭据不发网络请求 活动 run 的 other 被保护');
    assert.ok(!h.deleted.includes('other'), '活动 run 条目跳过');
    const byId = Object.fromEntries(ledger.listCloudSessions(h.dir).map((item) => [item.id, item]));
    assert.equal(byId['u2:other'].cleanupState, 'pending');
    assert.equal(byId['u3:fail'].cleanupState, 'pending', '429/5xx 类保持待重试');
    assert.ok(byId['u3:fail'].cleanupNextRetryAt > Date.now(), '失败后写入退避时间');
    assert.equal(byId['u4:auth'].cleanupState, 'blocked');
    assert.equal(byId['u4:auth'].cleanupBlockReason, 'auth');
    assert.equal(byId['u5:bad'].cleanupState, 'blocked');
    assert.equal(byId['u5:bad'].cleanupBlockReason, 'rejected');
    assert.ok(h.logs.some((line) => line.includes('自动清理云端会话失败 第1次')));
    assert.ok(h.scheduled.some((item) => item.ms >= 0), '清理后按最近退避安排下一次唤醒');
    assert.equal(typeof h.sandbox.forceCloudCleanupRetry().queued, 'number');
  } finally { h.cleanup(); }
});

test('清理调度：源码不再使用固定 6 小时补偿定时器，重试入口受 API 认证保护', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8');
  assert.equal(/routineCloudCleanupTimer = setInterval/.test(source), false);
  assert.ok(source.includes("p === '/api/automations/cloud-cleanup/retry'"));
  assert.ok(source.includes('scheduleCloudCleanup(ROUTINE_CLOUD_CLEANUP_STARTUP_DELAY_MS)'));
  const inject = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8');
  assert.ok(inject.includes('data-auto-cloud-retry') && inject.includes('/api/automations/cloud-cleanup/retry'));
  assert.ok(inject.includes('云端会话待清理 {n} 个') && inject.includes('云端会话无法清理 {n} 个 请检查账号登录或运行日志'));
});
