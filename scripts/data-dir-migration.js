'use strict';

/**
 * 品牌改名数据目录迁移：WorkDaddy/ → WorkBabby/
 *
 * 5.2.0.26 起项目正式改名 WorkBabby（CodeDaddy → CodeBabby），应用数据根目录名
 * 从 WorkDaddy 换成 WorkBabby。旧版本（≤ 5.2.0.25）用户的账号、备份、会话归属、
 * 配置与自动化都在旧目录里，升级后首次启动必须无损搬到新目录，否则会被当成全新安装。
 *
 * 规则：
 *   - 只处理平台默认应用支持根下的固定目录；自定义 WBSWITCH_DATA_DIR（不位于新目录下）
 *     不迁移，测试与隔离实例互不影响。
 *   - 新目录不存在：优先同卷改名（秒级、零额外占用）；改名失败（跨卷/权限）时退回复制，
 *     复制成功写入标记文件，旧目录保留作安全副本。
 *   - 新目录已存在但没有迁移标记（例如安装器先在 新目录 写入客户端选择配置，或旧版
 *     兄弟产品仍在运行）：优先零复制折入改名——把新目录已有文件以新目录版本为准折进
 *     旧目录（旧目录独有文件保留），整体删除新目录后把旧目录改名为新目录，旧路径建
 *     兼容链接，不产生第二份数据副本；只有折入遇到符号链接/非常规文件或文件操作失败时
 *     才退回「补齐旧目录缺失文件、不覆盖新目录已有文件」的复制合并兜底，并在标记里记
 *     keptLegacy/legacyRoot 供面板识别清理入口。完成后写标记。
 *   - 明确不做硬链接：硬链接会让新旧的 SQLite/JSON 原地写互相影响，破坏旧目录作为
 *     安全副本的意义，且跨卷无效。
 *   - 已写标记：直接跳过，重复调用幂等。
 *   - 安装器（Inno Setup）、daemon、Windows 原生启动器都调用同一份实现/CLI。
 */

const fs = require('fs');
const path = require('path');

const LEGACY_BRAND_DIR = 'WorkDaddy';
const CURRENT_BRAND_DIR = 'WorkBabby';
const MARKER_FILE = '.migrated-from-workdaddy.json';
// 临时/运行时文件不迁移：更新包缓存、临时目录、进程锁与端口状态属于旧机器现场。
const EXCLUDE_TOP_LEVEL = new Set([
  'update',
  'client-tmp',
  '.daemon.lock',
  'watchdog.pid',
  'daemon-exit.json',
  '.panel-ticket',
]);
const EXCLUDE_ANY_LEVEL = new Set(['.daemon.lock', 'watchdog.pid', '.panel-ticket']);

function legacyBrandDataRoot(appSupport) {
  return path.join(appSupport, LEGACY_BRAND_DIR);
}

function currentBrandDataRoot(appSupport) {
  return path.join(appSupport, CURRENT_BRAND_DIR);
}

function markerPath(currentRoot) {
  return path.join(currentRoot, MARKER_FILE);
}

function pathExists(target) {
  try { return fs.existsSync(target); } catch (_) { return false; }
}

function isPathInside(child, parent) {
  const resolvedChild = path.resolve(child);
  const resolvedParent = path.resolve(parent);
  const relative = path.relative(resolvedParent, resolvedChild);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function shouldMigrateForConfiguredDir(configuredDataDir, currentRoot, legacyRoot) {
  const configured = String(configuredDataDir == null ? '' : configuredDataDir).trim();
  if (!configured) return true;
  // 指向新品牌目录（含 profiles 子目录）的显式默认值属于正常迁移范围；
  // 旧版更新脚本 / 旧 systemd 单元可能把 WBSWITCH_DATA_DIR 固定成旧品牌默认路径，
  // 这类路径同样迁移，并把调用方的数据目录重映射到新品牌目录。
  return isPathInside(configured, currentRoot) || isPathInside(configured, legacyRoot);
}

function mapLegacyConfiguredDir(configuredDataDir, legacyRoot, currentRoot) {
  const configured = String(configuredDataDir == null ? '' : configuredDataDir).trim();
  if (!configured || !isPathInside(configured, legacyRoot)) return '';
  const relative = path.relative(path.resolve(legacyRoot), path.resolve(configured));
  return relative ? path.join(currentRoot, relative) : currentRoot;
}

/**
 * 迁移未成功（被跳过或失败）时调用方应继续使用的「旧目录等价路径」：
 *   - configured 位于新品牌目录内（含默认新目录）→ 映射回旧品牌目录下相同相对路径；
 *   - configured 本就位于旧品牌目录内 → 原样规范化返回；
 *   - 其它自定义路径或空值 → ''（由调用方自行决定兜底）。
 */
function legacyAliasFor(configuredDataDir, currentRoot, legacyRoot) {
  const configured = String(configuredDataDir == null ? '' : configuredDataDir).trim();
  if (!configured) return '';
  if (isPathInside(configured, currentRoot)) {
    const relative = path.relative(path.resolve(currentRoot), path.resolve(configured));
    return relative ? path.join(legacyRoot, relative) : legacyRoot;
  }
  if (isPathInside(configured, legacyRoot)) return path.resolve(configured);
  return '';
}

function writeMarker(currentRoot, payload) {
  try {
    fs.mkdirSync(currentRoot, { recursive: true });
    const target = markerPath(currentRoot);
    const temporary = target + '.tmp.' + process.pid;
    fs.writeFileSync(temporary, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, target);
    return true;
  } catch (_) {
    return false;
  }
}

// 读取迁移标记：拒绝符号链接与异常大的文件，解析失败按无标记处理。
function readMarker(currentRoot) {
  try {
    const file = markerPath(currentRoot);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function pruneTransientEntries(root) {
  for (const name of EXCLUDE_TOP_LEVEL) {
    try { fs.rmSync(path.join(root, name), { recursive: true, force: true }); } catch (_) {}
  }
}

function copyMissingTree(sourceRoot, targetRoot, options = {}) {
  const topLevel = options.topLevel === true;
  const stats = { copied: 0, skipped: 0, failed: 0, errors: [] };
  const entries = fs.readdirSync(sourceRoot, { withFileTypes: true });
  for (const entry of entries) {
    const name = entry.name;
    if (topLevel && EXCLUDE_TOP_LEVEL.has(name)) { stats.skipped += 1; continue; }
    if (!topLevel && EXCLUDE_ANY_LEVEL.has(name)) { stats.skipped += 1; continue; }
    const source = path.join(sourceRoot, name);
    const target = path.join(targetRoot, name);
    let sourceStat;
    try { sourceStat = fs.lstatSync(source); } catch (_) { stats.failed += 1; continue; }
    if (sourceStat.isSymbolicLink()) { stats.skipped += 1; continue; }
    if (sourceStat.isDirectory()) {
      try {
        if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
      } catch (_) { stats.failed += 1; continue; }
      const nested = copyMissingTree(source, target, { topLevel: false });
      stats.copied += nested.copied;
      stats.skipped += nested.skipped;
      stats.failed += nested.failed;
      if (nested.errors.length) stats.errors.push(...nested.errors.slice(0, 5));
      continue;
    }
    if (!sourceStat.isFile()) { stats.skipped += 1; continue; }
    if (fs.existsSync(target)) { stats.skipped += 1; continue; }
    const temporary = target + '.wbmig.' + process.pid + '.tmp';
    try {
      fs.copyFileSync(source, temporary);
      try { fs.chmodSync(temporary, sourceStat.mode & 0o777); } catch (_) {}
      fs.renameSync(temporary, target);
      stats.copied += 1;
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch (_) {}
      stats.failed += 1;
      if (stats.errors.length < 5) stats.errors.push(name + ': ' + (error && error.message ? error.message : String(error)));
    }
  }
  return stats;
}

/**
 * 折入复制：把 sourceDir（新目录）的内容递归覆盖到 targetDir（旧目录）。
 * 同名路径以 sourceDir 版本为准；旧目录独有文件保留。
 * 遇到符号链接/非常规文件直接抛错放弃折入，交给调用方回退复制合并。
 * 普通文件逐文件写临时文件再原子改名，失败不留下半截文件。
 */
let foldTempSeq = 0;
function foldTreeOver(sourceDir, targetDir, options = {}) {
  const topLevel = options.topLevel === true;
  const entries = fs.readdirSync(sourceDir);
  fs.mkdirSync(targetDir, { recursive: true });
  for (const name of entries) {
    // 转瞬目录与进程锁文件不折入：随后 pruneTransientEntries 会统一清掉，无需搬运复制。
    if ((topLevel && EXCLUDE_TOP_LEVEL.has(name)) || EXCLUDE_ANY_LEVEL.has(name)) continue;
    const source = path.join(sourceDir, name);
    const target = path.join(targetDir, name);
    const sourceStat = fs.lstatSync(source);
    if (sourceStat.isSymbolicLink()) {
      const linkError = new Error('fold-unsupported-entry');
      linkError.code = 'WBMIG_UNSUPPORTED_ENTRY';
      throw linkError;
    }
    let targetStat = null;
    try { targetStat = fs.lstatSync(target); } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    if (sourceStat.isDirectory()) {
      // 旧目录同路径是文件或链接：以新目录为准，先移除再建目录。
      if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
        fs.rmSync(target, { recursive: true, force: true });
        targetStat = null;
      }
      if (!targetStat) fs.mkdirSync(target, { recursive: true });
      foldTreeOver(source, target, { topLevel: false });
      continue;
    }
    if (!sourceStat.isFile()) {
      const typeError = new Error('fold-unsupported-entry');
      typeError.code = 'WBMIG_UNSUPPORTED_ENTRY';
      throw typeError;
    }
    // 旧目录同路径是目录或链接：以新目录的文件为准。
    if (targetStat && (targetStat.isSymbolicLink() || targetStat.isDirectory())) {
      fs.rmSync(target, { recursive: true, force: true });
    }
    foldTempSeq += 1;
    const temporary = target + '.wbfold.' + process.pid + '.' + foldTempSeq + '.tmp';
    try {
      fs.copyFileSync(source, temporary);
      try { fs.chmodSync(temporary, sourceStat.mode & 0o777); } catch (_) {}
      fs.renameSync(temporary, target);
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch (_) {}
      throw error;
    }
  }
}

/**
 * 新目录已存在时的零复制折入：把新目录内容折进旧目录（新目录版本优先），
 * 成功后删除新目录并把旧目录整体改名为新目录。
 * 返回 { ok:true } 或 { ok:false, reason, error }；失败时新目录保持原样，
 * 调用方走原有 copyMissingTree 合并兜底，不丢数据。
 */
function foldCurrentIntoLegacy(legacyRoot, currentRoot) {
  let currentStat;
  try { currentStat = fs.lstatSync(currentRoot); } catch (_) { return { ok: false, reason: 'current-missing' }; }
  if (currentStat.isSymbolicLink() || !currentStat.isDirectory()) return { ok: false, reason: 'current-not-directory' };
  let legacyStat;
  try { legacyStat = fs.lstatSync(legacyRoot); } catch (_) { return { ok: false, reason: 'legacy-missing' }; }
  if (legacyStat.isSymbolicLink() || !legacyStat.isDirectory()) return { ok: false, reason: 'legacy-not-directory' };
  try {
    foldTreeOver(currentRoot, legacyRoot, { topLevel: true });
  } catch (error) {
    return {
      ok: false,
      reason: error && error.code === 'WBMIG_UNSUPPORTED_ENTRY' ? 'unsupported-entry' : 'fold-failed',
      error: error && error.message ? error.message : String(error),
    };
  }
  try {
    // 全部折入成功后才移除新目录并改名旧目录；两步依赖同一卷（都在 appSupport 下）。
    fs.rmSync(currentRoot, { recursive: true, force: true });
    fs.renameSync(legacyRoot, currentRoot);
  } catch (error) {
    return { ok: false, reason: 'swap-failed', error: error && error.message ? error.message : String(error) };
  }
  return { ok: true };
}

/**
 * 把旧品牌数据目录迁移到新目录。同步执行，可在 daemon 读取任何配置前直接调用。
 *
 * 返回值里的「生效数据目录」语义：
 *   - effectiveDataDir：调用方（daemon / 启动器 / 安装脚本）本次启动应该使用的数据目录。
 *       · skipped-custom-data-dir：不迁移，返回 configured（调用方本就在用它；空则 ''）。
 *       · no-legacy：configured 指向旧默认路径时返回 mappedDataDir（把旧 env 重映射到新默认
 *         路径，即使新目录还不存在，避免新机器继续写入旧品牌目录）；否则 ''。
 *       · already / renamed / copied / merged：迁移已完成或本就无需迁移，effectiveDataDir =
 *         mappedDataDir || ''。'' 表示调用方默认/原 env 即新目录，无需额外设置。
 *         renamed 时若新目录原本已存在并走了折入零复制路径，返回 foldedCurrent:true 且
 *         标记 mode 为 'rename'；回退复制合并/复制的标记带 keptLegacy:true 与 legacyRoot。
 *       · skipped-legacy-daemon-running / failed：迁移未成功，绝不返回 mappedDataDir；
 *         effectiveDataDir 指向旧目录等价路径（legacyAliasFor(configured)，configured 为空且
 *         旧目录存在时用 legacyRoot），让调用方继续读旧目录的完整数据，等旧 daemon 退出后
 *         下次启动再迁移；否则 ''。
 *   - mappedDataDir：仅表示 configured 显式指向旧品牌默认路径时映射出的新品牌对应路径，
 *     仅在迁移完成（already/renamed/copied/merged）或无需搬迁（no-legacy）时返回。
 * @returns {{status:string, legacyRoot:string, currentRoot:string, effectiveDataDir:string, mappedDataDir?:string, copied?:number, skipped?:number, failed?:number, error?:string, linkedLegacy?:boolean, keptLegacy?:boolean, foldedCurrent?:boolean}}
 */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 说明进程存在但无权探测；ESRCH 表示进程已退出。
    return !!(error && error.code === 'EPERM');
  }
}

function lockPidAlive(lockFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    return pidAlive(Number(raw && raw.pid));
  } catch (_) {
    return false;
  }
}

function legacyDaemonRunning(legacyRoot) {
  // 共享根目录的 .daemon.lock 属于国内版 WorkBuddy；其余三个产品各自在
  // profiles/<id>/.daemon.lock 记录进程。任意一个旧品牌 daemon 仍在运行都不搬目录。
  if (lockPidAlive(path.join(legacyRoot, '.daemon.lock'))) return true;
  const profilesDir = path.join(legacyRoot, 'profiles');
  let entries = [];
  try { entries = fs.readdirSync(profilesDir, { withFileTypes: true }); } catch (_) { return false; }
  for (const entry of entries) {
    if (!entry || !entry.isDirectory()) continue;
    const lock = path.join(profilesDir, entry.name, '.daemon.lock');
    if (lockPidAlive(lock)) return true;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(profilesDir, entry.name, 'watchdog.pid'), 'utf8'));
      if (pidAlive(Number(raw && (raw.pid || raw)))) return true;
    } catch (_) {}
  }
  return false;
}

const MIGRATION_LOCK_FILE = '.workbabby-migration.lock';
const MIGRATION_LOCK_WAIT_MS = 8000;
const MIGRATION_LOCK_STALE_MS = 120000;

function migrationLockPath(appSupport) {
  return path.join(appSupport, MIGRATION_LOCK_FILE);
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {}
}

/**
 * 跨进程迁移互斥锁：多个产品同时首启或安装器与 daemon 同时启动时，只允许一个进程
 * 执行改名/复制/合并，其余进程等待后重查迁移标记，避免两边同时搬目录写坏数据。
 * 锁文件记录 pid 与写入时间；持有者进程已退出或超过 staleMs 视为陈旧锁并回收。
 */
function acquireMigrationLock(appSupport, options = {}) {
  const file = migrationLockPath(appSupport);
  const waitMs = Number.isFinite(options.waitMs) ? Math.max(0, options.waitMs) : MIGRATION_LOCK_WAIT_MS;
  const staleMs = Number.isFinite(options.staleMs) ? Math.max(1000, options.staleMs) : MIGRATION_LOCK_STALE_MS;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(appSupport, { recursive: true });
      const fd = fs.openSync(file, 'wx', 0o600);
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); } finally { try { fs.closeSync(fd); } catch (_) {} }
      return { acquired: true, file };
    } catch (error) {
      if (!error || error.code !== 'EEXIST') return { acquired: false, file };
      let stale = false;
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const pid = Number(raw && raw.pid);
        const at = Number(raw && raw.at) || 0;
        stale = !pidAlive(pid) || (Date.now() - at > staleMs);
      } catch (_) {
        try { stale = Date.now() - fs.statSync(file).mtimeMs > staleMs; } catch (_) { stale = true; }
      }
      if (stale) {
        try { fs.unlinkSync(file); } catch (_) {}
        continue;
      }
      if (Date.now() >= deadline) return { acquired: false, file };
      sleepSync(50);
    }
  }
}

function releaseMigrationLock(lock) {
  if (!lock || !lock.acquired) return;
  try { fs.unlinkSync(lock.file); } catch (_) {}
}

function migrateLegacyBrandDataDir(options = {}) {
  const appSupport = options.appSupport || require('./platform.js').appSupport;
  const legacyRoot = legacyBrandDataRoot(appSupport);
  const currentRoot = currentBrandDataRoot(appSupport);
  const base = { legacyRoot, currentRoot };
  const configured = String(options.configuredDataDir == null ? '' : options.configuredDataDir).trim();
  const mappedDataDir = mapLegacyConfiguredDir(configured, legacyRoot, currentRoot);
  // 迁移被跳过或失败时调用方继续使用旧数据目录（旧目录等价路径），避免落到空的新目录。
  const activeLegacyDir = () => legacyAliasFor(configured, currentRoot, legacyRoot) ||
    (!configured && pathExists(legacyRoot) ? legacyRoot : '');
  if (!shouldMigrateForConfiguredDir(configured, currentRoot, legacyRoot)) {
    return { ...base, status: 'skipped-custom-data-dir', effectiveDataDir: configured };
  }
  if (!pathExists(legacyRoot)) {
    // 旧目录不存在：若 configured 仍指向旧品牌默认路径（旧版脚本/旧 systemd 传入），
    // 无论映射后的新目录是否已存在都重映射到新品牌路径，避免新机器继续写旧目录。
    return {
      ...base,
      status: 'no-legacy',
      ...(mappedDataDir ? { mappedDataDir } : {}),
      effectiveDataDir: mappedDataDir || '',
    };
  }
  // 只有确认迁移成功（或早已完成迁移）才允许调用方把数据目录重映射到新路径；
  // failed / skipped 必须继续使用旧数据目录，避免指向空目录或半成品目录。
  if (pathExists(markerPath(currentRoot))) {
    return { ...base, status: 'already', ...(mappedDataDir ? { mappedDataDir } : {}), effectiveDataDir: mappedDataDir || '' };
  }
  // 旧品牌 daemon 仍在运行（用户同时开着旧版本）：不搬目录，避免拆散正在写入的数据。
  // 调用方继续使用旧目录等价路径，等旧 daemon 退出后下次启动再迁移。
  if (legacyDaemonRunning(legacyRoot)) {
    return { ...base, status: 'skipped-legacy-daemon-running', effectiveDataDir: activeLegacyDir() };
  }

  const lock = acquireMigrationLock(appSupport, { waitMs: options.lockWaitMs, staleMs: options.lockStaleMs });
  if (!lock.acquired) {
    // 另一个进程正在迁移（或长时间持锁）：若它已完成则按已完成返回，否则本次不搬目录继续用旧目录。
    if (pathExists(markerPath(currentRoot))) {
      return { ...base, status: 'already', ...(mappedDataDir ? { mappedDataDir } : {}), effectiveDataDir: mappedDataDir || '' };
    }
    return { ...base, status: 'failed', error: 'migration-lock-busy', effectiveDataDir: activeLegacyDir() };
  }
  let result;
  try {
    // 等锁期间其它进程可能已完成迁移或已把旧目录改名：在锁内重新核对现场。
    if (pathExists(markerPath(currentRoot))) {
      return { ...base, status: 'already', ...(mappedDataDir ? { mappedDataDir } : {}), effectiveDataDir: mappedDataDir || '' };
    }
    if (!pathExists(legacyRoot)) {
      return { ...base, status: 'failed', error: 'legacy-root-missing', effectiveDataDir: mappedDataDir || activeLegacyDir() };
    }
    result = migrateUnderLock(base, mappedDataDir, legacyRoot, currentRoot, activeLegacyDir);
    return result;
  } finally {
    releaseMigrationLock(lock);
  }
}

function migrateUnderLock(base, mappedDataDir, legacyRoot, currentRoot, activeLegacyDir) {
  if (!pathExists(currentRoot)) {
    try {
      fs.mkdirSync(path.dirname(currentRoot), { recursive: true });
      fs.renameSync(legacyRoot, currentRoot);
      // 更新缓存、临时目录与进程锁属于旧机器现场：仓库已改名、安装包已替换，
      // 保留旧更新计划/清单缓存会让新版本误判恢复中的更新尝试，改名后立即清掉。
      pruneTransientEntries(currentRoot);
      writeMarker(currentRoot, { migratedAt: new Date().toISOString(), mode: 'rename', source: legacyRoot });
      // 旧品牌数据目录保留为指向新目录的兼容链接（Windows 用 junction，免管理员权限）：
      // 旧版更新脚本、旧 systemd 单元与尚未升级的兄弟产品仍按旧路径读取同一份新数据。
      let linkedLegacy = false;
      if (!pathExists(legacyRoot)) {
        try {
          fs.symlinkSync(currentRoot, legacyRoot, process.platform === 'win32' ? 'junction' : 'dir');
          linkedLegacy = true;
        } catch (_) {}
      }
      return {
        ...base,
        status: 'renamed',
        ...(mappedDataDir ? { mappedDataDir } : {}),
        effectiveDataDir: mappedDataDir || '',
        linkedLegacy,
      };
    } catch (error) {
      // 跨卷或权限不允许改名：退回复制（旧目录保留，不删用户数据）
      try {
        fs.mkdirSync(currentRoot, { recursive: true });
        const copied = copyMissingTree(legacyRoot, currentRoot, { topLevel: true });
        if (copied.failed > 0) {
          return {
            ...base,
            status: 'failed',
            copied: copied.copied,
            skipped: copied.skipped,
            failed: copied.failed,
            error: copied.errors.join('; '),
            effectiveDataDir: activeLegacyDir(),
          };
        }
        writeMarker(currentRoot, { migratedAt: new Date().toISOString(), mode: 'copy', source: legacyRoot, legacyRoot, keptLegacy: true, copied: copied.copied, skipped: copied.skipped });
        return {
          ...base,
          status: 'copied',
          copied: copied.copied,
          skipped: copied.skipped,
          keptLegacy: true,
          ...(mappedDataDir ? { mappedDataDir } : {}),
          effectiveDataDir: mappedDataDir || '',
        };
      } catch (copyError) {
        return {
          ...base,
          status: 'failed',
          error: copyError && copyError.message ? copyError.message : String(copyError),
          effectiveDataDir: activeLegacyDir(),
        };
      }
    }
  }

  // 新目录已存在（安装器先写了客户端选择配置 / 新版本已启动过）：
  // 优先零复制折入改名——新目录版本优先折进旧目录，再把旧目录改名为新目录并建兼容链接。
  const folded = foldCurrentIntoLegacy(legacyRoot, currentRoot);
  if (folded.ok) {
    pruneTransientEntries(currentRoot);
    writeMarker(currentRoot, { migratedAt: new Date().toISOString(), mode: 'rename', source: legacyRoot, foldedCurrent: true });
    let linkedLegacy = false;
    if (!pathExists(legacyRoot)) {
      try {
        fs.symlinkSync(currentRoot, legacyRoot, process.platform === 'win32' ? 'junction' : 'dir');
        linkedLegacy = true;
      } catch (_) {}
    }
    return {
      ...base,
      status: 'renamed',
      foldedCurrent: true,
      ...(mappedDataDir ? { mappedDataDir } : {}),
      effectiveDataDir: mappedDataDir || '',
      linkedLegacy,
    };
  }

  // 折入失败（含符号链接/非常规文件或中途文件操作失败）：回退复制合并保底，
  // 只补旧目录缺失的文件，不覆盖新目录已有配置，旧目录保留作安全副本。
  try {
    fs.mkdirSync(currentRoot, { recursive: true });
    const merged = copyMissingTree(legacyRoot, currentRoot, { topLevel: true });
    if (merged.failed > 0) {
      return {
        ...base,
        status: 'failed',
        copied: merged.copied,
        skipped: merged.skipped,
        failed: merged.failed,
        error: merged.errors.join('; '),
        effectiveDataDir: activeLegacyDir(),
      };
    }
    writeMarker(currentRoot, { migratedAt: new Date().toISOString(), mode: 'merge', source: legacyRoot, legacyRoot, keptLegacy: true, copied: merged.copied, skipped: merged.skipped });
    return {
      ...base,
      status: 'merged',
      copied: merged.copied,
      skipped: merged.skipped,
      keptLegacy: true,
      ...(mappedDataDir ? { mappedDataDir } : {}),
      effectiveDataDir: mappedDataDir || '',
    };
  } catch (error) {
    return {
      ...base,
      status: 'failed',
      error: error && error.message ? error.message : String(error),
      effectiveDataDir: activeLegacyDir(),
    };
  }
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--app-support' && argv[i + 1]) { options.appSupport = argv[++i]; }
    else if (arg.startsWith('--app-support=')) { options.appSupport = arg.slice('--app-support='.length); }
    else if (arg === '--configured-data-dir' && argv[i + 1]) { options.configuredDataDir = argv[++i]; }
    else if (arg.startsWith('--configured-data-dir=')) { options.configuredDataDir = arg.slice('--configured-data-dir='.length); }
    else if (arg === '--print-data-dir') { options.printDataDir = true; }
  }
  return options;
}

function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv);
    if (!options.configuredDataDir && process.env.WBSWITCH_DATA_DIR) {
      options.configuredDataDir = process.env.WBSWITCH_DATA_DIR;
    }
    const result = migrateLegacyBrandDataDir(options);
    if (options.printDataDir) {
      // 供 macOS/Linux 启动脚本回读：effectiveDataDir 已包含「迁移失败/跳过时回退到旧目录
      // 等价路径」与「旧 env 重映射到新目录」两种语义；再回退 mappedDataDir / 原配置路径。
      const finalDir = result.effectiveDataDir || result.mappedDataDir || options.configuredDataDir || '';
      if (finalDir) process.stdout.write(finalDir + '\n');
      // failed 仍以退出码 1 结束，但 stdout 已输出选定的数据目录（调用方用 `|| true` 捕获）。
      return result.status === 'failed' ? 1 : 0;
    }
    process.stdout.write(JSON.stringify(result) + '\n');
    return result.status === 'failed' ? 1 : 0;
  } catch (error) {
    process.stderr.write(String(error && error.message ? error.message : error) + '\n');
    return 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  LEGACY_BRAND_DIR,
  CURRENT_BRAND_DIR,
  MARKER_FILE,
  legacyBrandDataRoot,
  currentBrandDataRoot,
  markerPath,
  readMarker,
  legacyDaemonRunning,
  isPathInside,
  migrateLegacyBrandDataDir,
  migrationLockPath,
  MIGRATION_LOCK_FILE,
  main,
};
