'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const D = require('../data-dir-migration.js');

function tempSupport(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbabby-data-migration-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return dir;
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

test('旧数据目录不存在：no-legacy 且不创建新目录', (t) => {
  const appSupport = tempSupport(t);
  const result = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(result.status, 'no-legacy');
  assert.equal(result.effectiveDataDir, '');
  assert.equal(fs.existsSync(path.join(appSupport, 'WorkBabby')), false);
});

test('同卷改名：旧目录整体搬到新目录，保留账号与配置并清理旧更新缓存/锁文件', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  writeFile(legacy, 'accounts/u1.info', 'secret-account');
  writeFile(legacy, 'profiles/workbuddy-ai/meta.json', '{"a":1}');
  writeFile(legacy, 'settings.json', '{"theme":"dark"}');
  writeFile(legacy, 'update/update-plan.json', '{"state":"applying"}');
  writeFile(legacy, 'update/update-manifest-cache.json', '{"stale":true}');
  writeFile(legacy, 'client-tmp/x.log', 'tmp');
  writeFile(legacy, '.daemon.lock', '{"pid":999999}');
  writeFile(legacy, 'watchdog.pid', '999999');

  const result = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(result.status, 'renamed');
  assert.equal(result.effectiveDataDir, '', '未显式指向旧默认路径时由调用方默认/原 env 使用新目录');
  assert.equal(result.linkedLegacy, true, '旧路径保留为指向新目录的兼容链接');
  const current = path.join(appSupport, 'WorkBabby');
  assert.equal(fs.lstatSync(legacy).isSymbolicLink(), true, '旧目录改为兼容链接');
  assert.equal(fs.readFileSync(path.join(legacy, 'settings.json'), 'utf8'), '{"theme":"dark"}', '经旧路径仍能读到迁移后的新数据');
  assert.equal(fs.readFileSync(path.join(current, 'accounts/u1.info'), 'utf8'), 'secret-account');
  assert.equal(fs.readFileSync(path.join(current, 'profiles/workbuddy-ai/meta.json'), 'utf8'), '{"a":1}');
  assert.equal(fs.readFileSync(path.join(current, 'settings.json'), 'utf8'), '{"theme":"dark"}');
  assert.equal(fs.existsSync(path.join(current, 'update')), false, '旧更新计划/清单缓存不带入新目录');
  assert.equal(fs.existsSync(path.join(current, 'client-tmp')), false);
  assert.equal(fs.existsSync(path.join(current, '.daemon.lock')), false);
  assert.equal(fs.existsSync(path.join(current, 'watchdog.pid')), false);
  assert.equal(fs.existsSync(D.markerPath(current)), true, '写入迁移标记');
  assert.equal(D.migrateLegacyBrandDataDir({ appSupport }).status, 'already', '有兼容链接与标记后重复调用直接跳过');
});

test('新目录已存在（安装器先写配置）：零复制折入改名，新配置胜出，旧目录变兼容链接并写标记幂等', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  const current = path.join(appSupport, 'WorkBabby');
  writeFile(legacy, 'accounts/u1.info', 'old-account');
  writeFile(legacy, 'workbuddy-target.json', '{"binary":"old"}');
  writeFile(legacy, 'blueprints/a.json', '{"x":1}');
  writeFile(legacy, 'update/update-check.json', '{"stale":true}');
  writeFile(current, 'workbuddy-target.json', '{"binary":"new-selected"}');
  writeFile(current, 'fresh.json', '{"keep":true}');

  const result = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(result.status, 'renamed');
  assert.equal(result.foldedCurrent, true, '走零复制折入路径');
  assert.equal(result.linkedLegacy, true, '旧路径改为指向新目录的兼容链接');
  assert.equal(result.effectiveDataDir, '');
  assert.equal(fs.lstatSync(legacy).isSymbolicLink(), true, '旧目录本身成为兼容链接不再占额外空间');
  assert.equal(fs.lstatSync(current).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(current, 'accounts/u1.info'), 'utf8'), 'old-account', '旧目录独有文件随改名保留');
  assert.equal(fs.readFileSync(path.join(current, 'blueprints/a.json'), 'utf8'), '{"x":1}');
  assert.equal(fs.readFileSync(path.join(current, 'workbuddy-target.json'), 'utf8'), '{"binary":"new-selected"}', '同名配置以新目录版本为准');
  assert.equal(fs.readFileSync(path.join(current, 'fresh.json'), 'utf8'), '{"keep":true}');
  assert.equal(fs.existsSync(path.join(current, 'update')), false, '转瞬目录剪掉不带入新目录');
  assert.equal(fs.existsSync(path.join(legacy, 'accounts/u1.info')), true, '经旧路径仍读到同一份数据');
  const marker = JSON.parse(fs.readFileSync(D.markerPath(current), 'utf8'));
  assert.equal(marker.mode, 'rename');
  assert.equal(marker.foldedCurrent, true);
  assert.equal(marker.source, legacy);
  assert.equal(marker.keptLegacy, undefined);
  assert.ok(marker.migratedAt);

  const again = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(again.status, 'already', '标记存在后重复调用幂等');
});

test('新目录含符号链接时放弃折入：回退复制合并保底并保留旧目录，标记带 keptLegacy 与 legacyRoot', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  const current = path.join(appSupport, 'WorkBabby');
  const external = tempSupport(t);
  writeFile(legacy, 'accounts/u1.info', 'old-account');
  writeFile(legacy, 'workbuddy-target.json', '{"binary":"old"}');
  writeFile(legacy, 'update/update-check.json', '{"stale":true}');
  writeFile(current, 'workbuddy-target.json', '{"binary":"new-selected"}');
  writeFile(current, 'fresh.json', '{"keep":true}');
  writeFile(external, 'ext.txt', 'external');
  fs.symlinkSync(external, path.join(current, 'linked-ext'), process.platform === 'win32' ? 'junction' : 'dir');

  const result = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(result.status, 'merged');
  assert.equal(result.keptLegacy, true, '回退合并保留旧目录');
  assert.equal(fs.lstatSync(legacy).isDirectory(), true);
  assert.equal(fs.lstatSync(legacy).isSymbolicLink(), false, '旧目录仍是真实目录');
  assert.equal(fs.readFileSync(path.join(current, 'accounts/u1.info'), 'utf8'), 'old-account');
  assert.equal(fs.readFileSync(path.join(current, 'workbuddy-target.json'), 'utf8'), '{"binary":"new-selected"}', '已有配置不被旧目录覆盖');
  assert.equal(fs.readFileSync(path.join(current, 'fresh.json'), 'utf8'), '{"keep":true}');
  assert.equal(fs.existsSync(path.join(current, 'update')), false);
  assert.equal(fs.existsSync(path.join(legacy, 'accounts/u1.info')), true, '合并模式保留旧目录作安全副本');
  const marker = JSON.parse(fs.readFileSync(D.markerPath(current), 'utf8'));
  assert.equal(marker.mode, 'merge');
  assert.equal(marker.keptLegacy, true);
  assert.equal(marker.legacyRoot, legacy);
  assert.equal(marker.source, legacy);
  assert.equal(D.migrateLegacyBrandDataDir({ appSupport }).status, 'already', '标记存在后重复调用幂等');
});

test('旧品牌 daemon 仍在运行：跳过迁移，避免拆散正在写入的数据', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  writeFile(legacy, 'accounts/u1.info', 'secret');
  writeFile(legacy, '.daemon.lock', JSON.stringify({ pid: process.pid }));
  const result = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(result.status, 'skipped-legacy-daemon-running');
  assert.equal(fs.existsSync(path.join(appSupport, 'WorkBabby')), false);
  assert.equal(fs.existsSync(path.join(legacy, 'accounts/u1.info')), true);
});

test('自定义数据目录不迁移；指向新默认目录（含 profiles 子目录）才迁移', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  writeFile(legacy, 'accounts/u1.info', 'secret');
  const custom = path.join(appSupport, 'elsewhere');
  const customResult = D.migrateLegacyBrandDataDir({ appSupport, configuredDataDir: custom });
  assert.equal(customResult.status, 'skipped-custom-data-dir');
  assert.equal(customResult.effectiveDataDir, custom, '自定义目录不迁移，调用方继续使用原配置');
  assert.equal(fs.existsSync(legacy), true);

  const profileDir = path.join(appSupport, 'WorkBabby', 'profiles', 'workbuddy-ai');
  const result = D.migrateLegacyBrandDataDir({ appSupport, configuredDataDir: profileDir });
  assert.equal(result.status, 'renamed');
  assert.equal(result.effectiveDataDir, '');
  assert.equal(fs.existsSync(path.join(appSupport, 'WorkBabby', 'accounts', 'u1.info')), true);
});

test('旧品牌默认数据目录作为显式配置时：迁移并返回映射后的新路径（旧版更新脚本/systemd 单元兼容）', (t) => {
  const appSupport = tempSupport(t);
  const legacyProfile = path.join(appSupport, 'WorkDaddy', 'profiles', 'workbuddy-ai');
  writeFile(legacyProfile, 'meta.json', '{"profile":"ai"}');
  const result = D.migrateLegacyBrandDataDir({ appSupport, configuredDataDir: legacyProfile });
  assert.equal(result.status, 'renamed');
  assert.equal(result.mappedDataDir, path.join(appSupport, 'WorkBabby', 'profiles', 'workbuddy-ai'));
  assert.equal(result.effectiveDataDir, result.mappedDataDir);
  assert.equal(fs.readFileSync(path.join(result.mappedDataDir, 'meta.json'), 'utf8'), '{"profile":"ai"}');
  // 旧路径已被搬走，后续再以旧路径启动时直接映射到新目录。
  const again = D.migrateLegacyBrandDataDir({ appSupport, configuredDataDir: legacyProfile });
  assert.equal(again.status, 'already');
  assert.equal(again.mappedDataDir, result.mappedDataDir);
  assert.equal(again.effectiveDataDir, result.mappedDataDir);
});

test('no-legacy 且 configured 指向旧默认路径：目标不存在也返回 mappedDataDir/effectiveDataDir 重映射到新目录', (t) => {
  const appSupport = tempSupport(t);
  const legacyProfile = path.join(appSupport, 'WorkDaddy', 'profiles', 'workbuddy-ai');
  const result = D.migrateLegacyBrandDataDir({ appSupport, configuredDataDir: legacyProfile });
  assert.equal(result.status, 'no-legacy');
  const mapped = path.join(appSupport, 'WorkBabby', 'profiles', 'workbuddy-ai');
  assert.equal(result.mappedDataDir, mapped);
  assert.equal(result.effectiveDataDir, mapped);
  assert.equal(fs.existsSync(mapped), false, '不创建新目录');
  assert.equal(fs.existsSync(path.join(appSupport, 'WorkDaddy')), false);
  // 指向旧根目录本身 → 映射到新根目录
  const rootResult = D.migrateLegacyBrandDataDir({ appSupport, configuredDataDir: path.join(appSupport, 'WorkDaddy') });
  assert.equal(rootResult.status, 'no-legacy');
  assert.equal(rootResult.mappedDataDir, path.join(appSupport, 'WorkBabby'));
  assert.equal(rootResult.effectiveDataDir, path.join(appSupport, 'WorkBabby'));
});

test('旧品牌 daemon 仍在运行：effectiveDataDir 指向旧目录等价路径，不返回 mappedDataDir', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  const current = path.join(appSupport, 'WorkBabby');
  writeFile(legacy, 'accounts/u1.info', 'secret');
  writeFile(legacy, '.daemon.lock', JSON.stringify({ pid: process.pid }));

  const noConfigured = D.migrateLegacyBrandDataDir({ appSupport });
  assert.equal(noConfigured.status, 'skipped-legacy-daemon-running');
  assert.equal(noConfigured.effectiveDataDir, legacy, '未指定配置时继续使用旧根目录');
  assert.equal(noConfigured.mappedDataDir, undefined);

  const newDefault = D.migrateLegacyBrandDataDir({
    appSupport,
    configuredDataDir: path.join(current, 'profiles', 'workbuddy-ai'),
  });
  assert.equal(newDefault.status, 'skipped-legacy-daemon-running');
  assert.equal(newDefault.effectiveDataDir, path.join(legacy, 'profiles', 'workbuddy-ai'), '新默认路径映射回旧目录等价路径（含 profiles 子路径）');
  assert.equal(newDefault.mappedDataDir, undefined);

  const legacyConfigured = D.migrateLegacyBrandDataDir({
    appSupport,
    configuredDataDir: path.join(legacy, 'profiles', 'workbuddy-ai'),
  });
  assert.equal(legacyConfigured.status, 'skipped-legacy-daemon-running');
  assert.equal(legacyConfigured.effectiveDataDir, path.resolve(legacy, 'profiles', 'workbuddy-ai'));
  assert.equal(legacyConfigured.mappedDataDir, undefined);
  assert.equal(fs.existsSync(current), false, '跳过迁移时不创建新目录');
  assert.equal(fs.existsSync(path.join(legacy, 'accounts/u1.info')), true, '旧数据保持完整');
});

test('--print-data-dir：迁移跳过时输出旧目录等价路径，no-legacy 旧默认路径输出映射后的新路径', (t) => {
  const { spawnSync } = require('node:child_process');
  const script = path.join(__dirname, '..', 'data-dir-migration.js');
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  const current = path.join(appSupport, 'WorkBabby');
  writeFile(legacy, 'accounts/u1.info', 'secret');
  writeFile(legacy, '.daemon.lock', JSON.stringify({ pid: process.pid }));
  const skipped = spawnSync(process.execPath, [
    script, '--print-data-dir', '--app-support', appSupport, '--configured-data-dir', path.join(current, 'profiles', 'workbuddy-ai'),
  ], { encoding: 'utf8' });
  assert.equal(skipped.status, 0);
  assert.equal(skipped.stdout.trim(), path.join(legacy, 'profiles', 'workbuddy-ai'));

  const emptySupport = tempSupport(t);
  const mapped = spawnSync(process.execPath, [
    script, '--print-data-dir', '--app-support', emptySupport, '--configured-data-dir', path.join(emptySupport, 'WorkDaddy'),
  ], { encoding: 'utf8' });
  assert.equal(mapped.status, 0);
  assert.equal(mapped.stdout.trim(), path.join(emptySupport, 'WorkBabby'));
});

test('迁移跨进程锁：持锁时等待后返回失败并继续用旧目录，陈旧锁可回收，成功完成后释放锁', (t) => {
  const appSupport = tempSupport(t);
  const legacy = path.join(appSupport, 'WorkDaddy');
  const current = path.join(appSupport, 'WorkBabby');
  writeFile(legacy, 'accounts/u1.info', 'secret');
  const lockFile = D.migrationLockPath(appSupport);
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }));
  const busy = D.migrateLegacyBrandDataDir({ appSupport, lockWaitMs: 80 });
  assert.equal(busy.status, 'failed');
  assert.equal(busy.error, 'migration-lock-busy');
  assert.equal(busy.effectiveDataDir, legacy, '未迁移时调用方继续使用旧目录');
  assert.equal(fs.existsSync(current), false, '持锁期间不改动目录');
  assert.equal(fs.existsSync(lockFile), true, '不能删除其它活进程持有的锁');
  assert.equal(fs.readFileSync(path.join(legacy, 'accounts/u1.info'), 'utf8'), 'secret');

  // 持锁进程已不存在：陈旧锁被回收后正常完成迁移并清理锁文件。
  fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, at: Date.now() }));
  const stale = D.migrateLegacyBrandDataDir({ appSupport, lockWaitMs: 200 });
  assert.equal(stale.status, 'renamed');
  assert.ok(fs.existsSync(path.join(current, 'accounts/u1.info')));
  assert.equal(fs.existsSync(lockFile), false, '迁移完成后释放锁文件');
});
