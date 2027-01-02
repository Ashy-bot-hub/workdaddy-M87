'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const automation = require('../automation.js');
const { PROFILES } = require('../profiles.js');

automation.configureAutomationRuntime({ version: 'test', profileId: 'workbuddy-cn', platform: process.platform });
const builtinDir = path.join(__dirname, '..', 'builtin', 'automations');
const readPreset = (name) => JSON.parse(fs.readFileSync(path.join(builtinDir, name), 'utf8').replace(/^\uFEFF/, ''));
const tempDir = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbs-owned-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('内置任务安装写模板调度哈希，升级保留用户自定义定时', (t) => {
  const dir = tempDir(t);
  const file = path.join(builtinDir, 'daily-account-checkin.json');
  const profile = PROFILES['workbuddy-cn'];
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'installed');
  const markersFile = path.join(dir, 'automation-builtins.json');
  const markers = () => JSON.parse(fs.readFileSync(markersFile, 'utf8'));
  const id = 'daily-account-checkin';
  const marker = markers()[id];
  assert.equal(marker.managed, true);
  assert.ok(marker.templateScheduleHash && marker.templateTriggerHash, '记录模板调度与触发哈希');

  const storeFile = path.join(dir, 'automations.json');
  const readTasks = () => JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  const tasks = readTasks();
  const current = tasks.find((item) => item.id === id);
  current.schedule = { type: 'daily', time: '05:00', catchUp: true };
  current.trigger = { type: 'manual', oncePerNavigation: true };
  current['x-workbabby-account-uids'] = ['uid-a'];
  fs.writeFileSync(storeFile, JSON.stringify(tasks));
  const lowered = markers(); lowered[id].revision = 1; fs.writeFileSync(markersFile, JSON.stringify(lowered));

  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'upgraded');
  const upgraded = readTasks().find((item) => item.id === id);
  assert.deepEqual(upgraded.schedule, { type: 'daily', time: '05:00', catchUp: true }, '用户定时不被模板覆盖');
  assert.deepEqual(upgraded['x-workbabby-account-uids'], ['uid-a'], '升级保留账号范围等根级字段');
  assert.equal(upgraded.trigger.type, 'manual', '升级保留用户自定义触发');
  assert.equal(markers()[id].revision, readPreset('daily-account-checkin.json').revision, '标记推进到新 revision');

  const reinstall = markers(); reinstall[id].revision = 1; fs.writeFileSync(markersFile, JSON.stringify(reinstall));
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'upgraded');
  assert.deepEqual(readTasks().find((item) => item.id === id).schedule, { type: 'daily', time: '05:00', catchUp: true }, '后续升级仍保留用户定时');
});

test('旧 marker=true 且内容未命中历史哈希时不覆盖并转用户所有', (t) => {
  const dir = tempDir(t);
  const file = path.join(builtinDir, 'daily-account-checkin.json');
  const preset = readPreset('daily-account-checkin.json');
  const custom = { ...preset, name: '用户自定义签到', schedule: { type: 'daily', time: '05:00' } };
  const storeFile = path.join(dir, 'automations.json');
  fs.writeFileSync(storeFile, JSON.stringify([custom]));
  fs.writeFileSync(path.join(dir, 'automation-builtins.json'), JSON.stringify({ [preset.id]: true }));
  assert.equal(automation.installBuiltinTask(dir, file, PROFILES['workbuddy-cn']).status, 'skipped');
  assert.deepEqual(JSON.parse(fs.readFileSync(storeFile, 'utf8')), [custom], '原任务保持原样');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'automation-builtins.json'), 'utf8'))[preset.id].managed, false);
});

test('删除写 managed:false 墓碑，reAdmit 不复活用户所有标记，重建同 id 不被接管', (t) => {
  const dir = tempDir(t);
  const file = path.join(builtinDir, 'daily-growth-buddy-claim.json');
  const profile = PROFILES['workbuddy-cn'];
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'installed');
  const id = 'daily-growth-buddy-claim';
  automation.tombstoneBuiltinTasks(dir, [id]);
  const markers = () => JSON.parse(fs.readFileSync(path.join(dir, 'automation-builtins.json'), 'utf8'));
  assert.deepEqual(markers()[id], { managed: false });
  assert.equal(automation.reAdmitBuiltinTask(dir, id), false, '不清理 managed:false 墓碑');
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'skipped', '墓碑阻止自动重装');
  const custom = { ...readPreset('daily-growth-buddy-claim.json'), name: '用户重建任务' };
  fs.writeFileSync(path.join(dir, 'automations.json'), JSON.stringify([custom]));
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'skipped');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'automations.json'), 'utf8'))[0].name, '用户重建任务');
});

test('detachBuiltinTask 解除内置并可选写回定时，之后安装流程不再触碰', (t) => {
  const dir = tempDir(t);
  const file = path.join(builtinDir, 'daily-growth-streak-claim.json');
  const profile = PROFILES['workbuddy-cn'];
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'installed');
  const id = 'daily-growth-streak-claim';
  const result = automation.detachBuiltinTask(dir, { id, schedule: { type: 'daily', time: '05:00' } });
  assert.equal(result.status, 'detached');
  assert.deepEqual(result.task.schedule, { type: 'daily', time: '05:00' });
  const markers = JSON.parse(fs.readFileSync(path.join(dir, 'automation-builtins.json'), 'utf8'));
  assert.deepEqual(markers[id], { managed: false });
  assert.equal(automation.detachBuiltinTask(dir, { id }).status, 'not-managed');
  assert.equal(automation.detachBuiltinTask(dir, { id: 'unknown-task' }).status, 'not-found');
  const tasks = JSON.parse(fs.readFileSync(path.join(dir, 'automations.json'), 'utf8'));
  assert.equal(tasks[0].id, id, '保留任务 id 与本体');
  assert.equal(automation.installBuiltinTask(dir, file, profile).status, 'skipped');
});

test('多对 session.create+wait 的重试型 hy3 任务可一次性全部升级', () => {
  const legacy = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'legacy-keep-accounts-active-hy3-skip-active-today.json'), 'utf8'));
  const task = JSON.parse(JSON.stringify(legacy));
  task.id = 'retry-0540';
  task.steps[1].steps.push(JSON.parse(JSON.stringify(task.steps[1].steps[0])));
  assert.equal(automation.isStandaloneHy3KeepAliveTask(task), true);
  const migrated = automation.migrateHy3TasksForStandalone(task);
  assert.deepEqual(migrated.migrated, ['retry-0540']);
  const steps = migrated.tasks.steps;
  assert.equal(JSON.stringify(steps).includes('session.create'), false);
  assert.equal(JSON.stringify(steps).includes('session.wait'), false);
  assert.equal((JSON.stringify(steps).match(/session\.cloudCreate/g) || []).length, 2);
  assert.equal(automation.blockingOpsForStandalone(migrated.tasks).length, 0);
  assert.doesNotThrow(() => automation.validateTask(migrated.tasks, 'workbuddy-cn'));
});

test('retry 或 waitUntil 内的配对与多余未配对发送步骤整体拒绝升级', () => {
  const legacy = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'legacy-keep-accounts-active-hy3-skip-active-today.json'), 'utf8'));
  const inRetry = JSON.parse(JSON.stringify(legacy));
  inRetry.steps[1].steps[0] = { op: 'logic.retry', times: 2, delayMs: 1000, steps: inRetry.steps[1].steps[0].steps };
  assert.equal(automation.isStandaloneHy3KeepAliveTask(inRetry), false);
  const stray = JSON.parse(JSON.stringify(legacy));
  stray.steps[1].steps[0].steps.push({ op: 'session.create', message: '1+1=', model: 'hy3' });
  assert.equal(automation.isStandaloneHy3KeepAliveTask(stray), false);
  const wrongModel = JSON.parse(JSON.stringify(legacy));
  wrongModel.steps[1].steps[0].steps[1].model = 'deepseek-v4.1-flash';
  assert.equal(automation.isStandaloneHy3KeepAliveTask(wrongModel), false);
});
