'use strict';

// 云端会话本地账本：只记录「哪次自动化在哪个账号下开过云端会话」这类元数据，
// 供跨账号保活的运行结束清理使用。绝不写官方会话数据库、绝不落 token/link/accessToken
// 等凭据；采用白名单字段 + 原子写（tmp + fsync + rename + 0600，Windows 重试）。

const fs = require('fs');
const path = require('path');
const { replaceFileWithRetry } = require('./atomic-file-write.js');

const LEDGER_FILE = 'cloud-sessions.json';
const LEDGER_VERSION = 2;
const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_AGE_DAYS = 90;
const MAX_PENDING_ENTRIES = 350;
const MAX_BLOCKED_ENTRIES = 150;
const HARD_MAX_ENTRIES = 1200;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUP_GRACE_MS = 5 * 60 * 1000;
const MAX_FIELD_LENGTH = 512;
const MAX_ERROR_LENGTH = 200;
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
const RETRY_JITTER_RATIO = 0.2;
const BLOCK_REASONS = ['auth', 'credential', 'rejected', 'invalid'];
const ALLOWED_FIELDS = [
  'accountUid', 'conversationId', 'sessionId', 'model', 'stopReason', 'taskId', 'runId',
];

function cloudSessionLedgerFile(dataDir) {
  return path.join(String(dataDir || ''), LEDGER_FILE);
}

function cleanText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return text.length > MAX_FIELD_LENGTH ? text.slice(0, MAX_FIELD_LENGTH) : text;
}

function cleanErrorText(value) {
  const raw = value && typeof value === 'object' && value.message
    ? String(value.message)
    : String(value == null ? '' : value);
  const text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer 已隐藏')
    .replace(/(authorization|cookie|token|secret|password|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1 已隐藏')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '凭据已隐藏')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_ERROR_LENGTH ? text.slice(0, MAX_ERROR_LENGTH) : text;
}

function cleanTimestamp(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
}

function retryDelayMs(attempts, random = Math.random) {
  const exponent = Math.max(0, Math.min(Number(attempts) - 1 || 0, 10));
  const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * Math.pow(2, exponent));
  const sample = typeof random === 'function' ? Number(random()) : 0.5;
  const jitter = 1 + (Math.max(0, Math.min(1, Number.isFinite(sample) ? sample : 0.5)) * 2 - 1) * RETRY_JITTER_RATIO;
  return Math.max(Math.round(base * (1 - RETRY_JITTER_RATIO)), Math.min(RETRY_MAX_MS, Math.round(base * jitter)));
}

function parseCreatedAt(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === 'string' || typeof value === 'number') {
    const text = String(value).trim();
    const numeric = Number(text);
    if (Number.isFinite(numeric) && numeric > 0) return Math.floor(numeric);
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeRecord(entry, fallbackCreatedAt) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const record = { id: cleanText(source.id) };
  for (const field of ALLOWED_FIELDS) record[field] = cleanText(source[field]);
  if (!record.id) {
    const key = record.conversationId || record.sessionId || record.taskId || record.runId;
    record.id = record.accountUid && key ? `${record.accountUid}:${key}` : key;
  }
  record.createdAt = parseCreatedAt(source.createdAt, fallbackCreatedAt);
  record.cleanupAttempts = cleanTimestamp(source.cleanupAttempts);
  record.cleanupLastAttemptAt = cleanTimestamp(source.cleanupLastAttemptAt);
  record.cleanupNextRetryAt = cleanTimestamp(source.cleanupNextRetryAt);
  record.cleanupLastError = cleanErrorText(source.cleanupLastError);
  record.cleanupState = source.cleanupState === 'blocked' ? 'blocked' : 'pending';
  record.cleanupBlockReason = BLOCK_REASONS.includes(source.cleanupBlockReason) ? source.cleanupBlockReason : '';
  record.cleanupBlockedAt = cleanTimestamp(source.cleanupBlockedAt);
  record.cleanupBlockSignature = cleanText(source.cleanupBlockSignature).slice(0, 128);
  return record;
}

function logFailure(action, error) {
  try {
    console.warn(`[cloud-session-ledger] ${action} 失败: ${error && error.message ? error.message : String(error)}`);
  } catch (_) { /* 日志本身不得影响自动化流程 */ }
}

function readEntries(dataDir) {
  try {
    const raw = fs.readFileSync(cloudSessionLedgerFile(dataDir), 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed
      : parsed && Array.isArray(parsed.entries) ? parsed.entries
      : parsed && Array.isArray(parsed.sessions) ? parsed.sessions : [];
    const now = Date.now();
    return list.filter((item) => item && typeof item === 'object')
      .map((item) => normalizeRecord(item, now))
      .filter((item) => item.id);
  } catch (_) {
    // 文件不存在或内容损坏时按空账本处理，绝不抛异常打断调用方。
    return [];
  }
}

function writeEntries(dataDir, entries) {
  const file = cloudSessionLedgerFile(dataDir);
  fs.mkdirSync(String(dataDir || ''), { recursive: true, mode: 0o700 });
  replaceFileWithRetry(file, JSON.stringify({ version: LEDGER_VERSION, entries }, null, 2) + '\n', 0o600);
}

function pruneOptions(options = {}) {
  const maxEntries = Number(options.maxEntries);
  const maxPending = Number(options.maxPending);
  const maxBlocked = Number(options.maxBlocked);
  const maxAgeDays = Number(options.maxAgeDays);
  const now = Number(options.now);
  const pendingCap = Number.isFinite(maxPending) ? Math.max(0, Math.floor(maxPending)) : MAX_PENDING_ENTRIES;
  const blockedCap = Number.isFinite(maxBlocked) ? Math.max(0, Math.floor(maxBlocked)) : MAX_BLOCKED_ENTRIES;
  return {
    maxEntries: Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MAX_ENTRIES,
    maxPending: Math.min(pendingCap, Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : MAX_PENDING_ENTRIES),
    maxBlocked: blockedCap,
    maxAgeDays: Number.isFinite(maxAgeDays) ? Math.max(0, maxAgeDays) : DEFAULT_MAX_AGE_DAYS,
    now: Number.isFinite(now) && now > 0 ? now : Date.now(),
  };
}

function droppedInfo(entry, reason) {
  return {
    id: entry.id, accountUid: entry.accountUid, conversationId: entry.conversationId,
    state: entry.cleanupState === 'blocked' ? 'blocked' : 'pending', reason,
    attempts: Number(entry.cleanupAttempts) || 0, createdAt: Number(entry.createdAt) || 0,
  };
}

function pruneEntriesDetailed(entries, options = {}) {
  const { maxEntries, maxPending, maxBlocked, maxAgeDays, now } = pruneOptions(options);
  const cutoff = now - maxAgeDays * DAY_MS;
  const dropped = [];
  const pending = [];
  const blocked = [];
  for (const item of entries) {
    if (!item) continue;
    if (item.cleanupState === 'blocked') {
      // 永久非法条目与超龄幽灵条目一样允许按创建时间淘汰，避免永久占用 blocked 配额且无法清理。
      if (item.cleanupBlockReason === 'invalid' && Number(item.createdAt) < cutoff) { dropped.push(droppedInfo(item, 'age')); continue; }
      blocked.push(item); continue;
    }
    // 仅裁从未尝试清理且超龄的幽灵条目；失败过或正在退避的条目留给重试后再处理。
    if (!(Number(item.cleanupAttempts) > 0) && Number(item.createdAt) < cutoff) { dropped.push(droppedInfo(item, 'age')); continue; }
    pending.push(item);
  }
  // pending 保留最近的优先；失败过的条目优先于未尝试的保留，避免重试多次的条目被新条目挤掉。
  pending.sort((left, right) => {
    const la = Number(left.cleanupAttempts) > 0 ? 0 : 1;
    const ra = Number(right.cleanupAttempts) > 0 ? 0 : 1;
    return la - ra || Number(right.createdAt) - Number(left.createdAt) || String(left.id).localeCompare(String(right.id));
  });
  const keptPending = pending.slice(0, maxPending);
  const droppedPending = pending.slice(maxPending);
  for (const item of droppedPending) dropped.push(droppedInfo(item, 'pending-cap'));
  // blocked 独立配额：只有 blocked 超过上限才淘汰最旧的，不会被 pending 增长挤出。
  blocked.sort((left, right) => Number(right.cleanupBlockedAt || right.createdAt) - Number(left.cleanupBlockedAt || left.createdAt) || String(left.id).localeCompare(String(right.id)));
  const keptBlocked = blocked.slice(0, maxBlocked);
  const droppedBlocked = blocked.slice(maxBlocked);
  for (const item of droppedBlocked) dropped.push(droppedInfo(item, 'blocked-cap'));
  let pendingFinal = keptPending;
  const allowedPending = Math.max(0, maxEntries - keptBlocked.length);
  if (pendingFinal.length > allowedPending) {
    for (const item of pendingFinal.slice(allowedPending)) dropped.push(droppedInfo(item, 'max-entries'));
    pendingFinal = pendingFinal.slice(0, allowedPending);
  }
  const kept = [...pendingFinal, ...keptBlocked];
  return {
    kept,
    removed: entries.length - kept.length,
    removedPending: droppedPending.length + Math.max(0, keptPending.length - pendingFinal.length),
    removedBlocked: droppedBlocked.length,
    dropped: dropped.slice(0, 100),
  };
}

function pruneEntries(entries, options = {}) {
  return pruneEntriesDetailed(entries, options).kept;
}

function recordCloudSession(dataDir, entry) {
  try {
    const now = Date.now();
    const incoming = normalizeRecord(entry, now);
    if (!incoming.id) return null;
    // 新记录强制从可用清理状态开始，忽略外部传入的清理元数据。
    incoming.cleanupAttempts = 0;
    incoming.cleanupLastAttemptAt = 0;
    incoming.cleanupNextRetryAt = 0;
    incoming.cleanupLastError = '';
    incoming.cleanupState = 'pending';
    incoming.cleanupBlockReason = '';
    incoming.cleanupBlockedAt = 0;
    incoming.cleanupBlockSignature = '';
    const entries = readEntries(dataDir);
    const index = entries.findIndex((item) => item.id === incoming.id);
    let record;
    if (index >= 0) {
      // 幂等：重复记录不新增条目、不重置 createdAt 与已有清理元数据；只补充后续非空字段。
      const current = entries[index];
      record = { ...current };
      for (const field of ALLOWED_FIELDS) {
        if (incoming[field]) record[field] = incoming[field];
      }
      entries[index] = record;
    } else {
      record = incoming;
      entries.push(record);
    }
    // 正常写入不再裁剪：裁剪统一由维护 pass 在重试之后显式调用；仅保留硬上限防爆。
    let next = entries;
    if (next.length > HARD_MAX_ENTRIES) {
      const trimmed = pruneEntriesDetailed(next, { now, maxEntries: HARD_MAX_ENTRIES, maxPending: Math.max(MAX_PENDING_ENTRIES, HARD_MAX_ENTRIES - MAX_BLOCKED_ENTRIES), maxBlocked: MAX_BLOCKED_ENTRIES });
      next = trimmed.kept;
    }
    writeEntries(dataDir, next);
    return record;
  } catch (error) {
    logFailure('recordCloudSession', error);
    return null;
  }
}

function listCloudSessions(dataDir, uid) {
  const filterUid = cleanText(uid);
  const entries = readEntries(dataDir)
    .filter((item) => !filterUid || item.accountUid === filterUid);
  entries.sort((left, right) => Number(right.createdAt) - Number(left.createdAt) || String(left.id).localeCompare(String(right.id)));
  return entries;
}

function deleteCloudSession(dataDir, id) {
  const target = cleanText(id);
  if (!target) return { removed: false };
  try {
    const entries = readEntries(dataDir);
    const kept = entries.filter((item) => item.id !== target);
    if (kept.length === entries.length) return { removed: false };
    writeEntries(dataDir, kept);
    return { removed: true };
  } catch (error) {
    logFailure('deleteCloudSession', error);
    return { removed: false, error: error && error.message ? error.message : String(error) };
  }
}

/** 记录一次云端会话清理失败并安排退避重试；只改账本元数据，不抛异常打断运行。 */
function markCloudSessionCleanupFailure(dataDir, id, error, options = {}) {
  const target = cleanText(id);
  if (!target) return null;
  try {
    const entries = readEntries(dataDir);
    const index = entries.findIndex((item) => item.id === target);
    if (index < 0) return null;
    const now = cleanTimestamp(options.now) || Date.now();
    const previous = entries[index];
    const attempts = (Number(previous.cleanupAttempts) || 0) + 1;
    const blocked = options.state === 'blocked';
    const record = {
      ...previous,
      cleanupAttempts: attempts,
      cleanupLastAttemptAt: now,
      cleanupLastError: cleanErrorText(error),
      cleanupState: blocked ? 'blocked' : 'pending',
      cleanupBlockReason: blocked && BLOCK_REASONS.includes(options.blockReason) ? options.blockReason : '',
      cleanupBlockedAt: blocked ? now : 0,
      cleanupBlockSignature: blocked ? cleanText(options.blockSignature).slice(0, 128) : '',
      cleanupNextRetryAt: blocked ? 0 : now + retryDelayMs(attempts, options.random),
    };
    entries[index] = record;
    writeEntries(dataDir, entries);
    return record;
  } catch (failure) {
    logFailure('markCloudSessionCleanupFailure', failure);
    return null;
  }
}

function isValidCloudEntry(entry) {
  return !!(entry && cleanText(entry.accountUid) && cleanText(entry.conversationId));
}

function reconcileCloudCleanupState(dataDir, options = {}) {
  try {
    const now = cleanTimestamp(options.now) || Date.now();
    const signatureOf = typeof options.signatureOf === 'function' ? options.signatureOf : () => '';
    const entries = readEntries(dataDir);
    let changed = 0;
    for (const entry of entries) {
      if (!isValidCloudEntry(entry)) {
        if (entry.cleanupState !== 'blocked' || entry.cleanupBlockReason !== 'invalid') {
          entry.cleanupState = 'blocked';
          entry.cleanupBlockReason = 'invalid';
          entry.cleanupBlockedAt = entry.cleanupBlockedAt || now;
          entry.cleanupNextRetryAt = 0;
          changed += 1;
        }
        continue;
      }
      if (entry.cleanupState !== 'blocked') continue;
      if (entry.cleanupBlockReason !== 'auth' && entry.cleanupBlockReason !== 'credential') continue;
      let signature = '';
      try { signature = cleanText(signatureOf(entry.accountUid)).slice(0, 128); } catch (_) { signature = ''; }
      if (signature && signature !== entry.cleanupBlockSignature) {
        entry.cleanupState = 'pending';
        entry.cleanupBlockReason = '';
        entry.cleanupBlockedAt = 0;
        entry.cleanupBlockSignature = '';
        entry.cleanupAttempts = 0;
        entry.cleanupNextRetryAt = now;
        changed += 1;
      }
    }
    if (changed) writeEntries(dataDir, entries);
    return changed;
  } catch (error) {
    logFailure('reconcileCloudCleanupState', error);
    return 0;
  }
}

function summarizeCloudCleanup(dataDir, now) {
  try {
    const entries = readEntries(dataDir);
    const at = cleanTimestamp(now) || Date.now();
    let pending = 0, blocked = 0, retryable = 0, nextRetryAt = 0;
    let dueNow = false;
    for (const entry of entries) {
      if (entry.cleanupState === 'blocked') {
        blocked += 1;
        if (entry.cleanupBlockReason !== 'invalid') retryable += 1;
        continue;
      }
      pending += 1;
      retryable += 1;
      const due = Number(entry.cleanupNextRetryAt) || 0;
      // 已到期或从未安排退避的条目统一返回 0：该字段进入面板长轮询签名，必须稳定可复现。
      if (!due || due <= at) dueNow = true;
      else if (!nextRetryAt || due < nextRetryAt) nextRetryAt = due;
    }
    return { pending, blocked, retryable, nextRetryAt: dueNow ? 0 : nextRetryAt };
  } catch (_) {
    return { pending: 0, blocked: 0, retryable: 0, nextRetryAt: 0 };
  }
}

function forceRetryCloudSessions(dataDir, options = {}) {
  try {
    const now = cleanTimestamp(options.now) || Date.now();
    const entries = readEntries(dataDir);
    let queued = 0;
    for (const entry of entries) {
      if (!isValidCloudEntry(entry)) continue;
      if (entry.cleanupState !== 'blocked') {
        if (Number(entry.cleanupNextRetryAt) > now || !entry.cleanupNextRetryAt) { entry.cleanupNextRetryAt = now; queued += 1; }
        continue;
      }
      if (entry.cleanupBlockReason === 'invalid') continue;
      entry.cleanupState = 'pending';
      entry.cleanupBlockReason = '';
      entry.cleanupBlockedAt = 0;
      entry.cleanupBlockSignature = '';
      entry.cleanupAttempts = 0;
      entry.cleanupNextRetryAt = now;
      queued += 1;
    }
    if (queued) writeEntries(dataDir, entries);
    return queued;
  } catch (error) {
    logFailure('forceRetryCloudSessions', error);
    return 0;
  }
}

function planCloudCleanupTargets(entries, options = {}) {
  const now = cleanTimestamp(options.now) || Date.now();
  const max = Math.max(1, Math.min(500, Math.floor(Number(options.max) || 20)));
  const graceMs = Number.isFinite(Number(options.graceMs)) ? Math.max(0, Number(options.graceMs)) : CLEANUP_GRACE_MS;
  const mode = options.mode === 'run' ? 'run' : 'sweep';
  const runId = cleanText(options.runId);
  const activeRunIds = options.activeRunIds instanceof Set ? options.activeRunIds : new Set(Array.isArray(options.activeRunIds) ? options.activeRunIds : []);
  const list = entries.filter((entry) => {
    if (!entry || entry.cleanupState === 'blocked' || !isValidCloudEntry(entry)) return false;
    if (mode === 'run') return !!runId && entry.runId === runId;
    if (entry.runId && activeRunIds.has(entry.runId)) return false;
    if (!entry.runId && Number(entry.createdAt) + graceMs > now) return false;
    const due = Number(entry.cleanupNextRetryAt) || 0;
    return !due || due <= now;
  });
  list.sort((left, right) => (Number(left.cleanupNextRetryAt) || 0) - (Number(right.cleanupNextRetryAt) || 0)
    || Number(left.createdAt) - Number(right.createdAt) || String(left.id).localeCompare(String(right.id)));
  return list.slice(0, max);
}

function pruneCloudSessions(dataDir, options = {}) {
  try {
    const entries = readEntries(dataDir);
    const result = pruneEntriesDetailed(entries, options);
    if (result.removed > 0) writeEntries(dataDir, result.kept);
    return { removed: result.removed, removedPending: result.removedPending, removedBlocked: result.removedBlocked, dropped: result.dropped };
  } catch (error) {
    logFailure('pruneCloudSessions', error);
    return { removed: 0, removedPending: 0, removedBlocked: 0, dropped: [] };
  }
}

module.exports = {
  cloudSessionLedgerFile,
  recordCloudSession,
  listCloudSessions,
  deleteCloudSession,
  markCloudSessionCleanupFailure,
  pruneCloudSessions,
  reconcileCloudCleanupState,
  summarizeCloudCleanup,
  forceRetryCloudSessions,
  planCloudCleanupTargets,
  isValidCloudEntry,
  retryDelayMs,
  cleanErrorText,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_AGE_DAYS,
  MAX_PENDING_ENTRIES,
  MAX_BLOCKED_ENTRIES,
  HARD_MAX_ENTRIES,
  CLEANUP_GRACE_MS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  RETRY_JITTER_RATIO,
};
