'use strict';
// 自动化安全行为：限流过期兜底、waitUntil 限制、能力校验与内置任务安装/清理。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createCreditUsageStore } = require('../credit-usage-store.js');
const automation = require('../automation.js');
const { PROFILES } = require('../profiles.js');
const { validateTask, reAdmitBuiltinTask, capabilityText, CAPABILITIES, installBuiltinTask, removeUnlistedBuiltinTasks } = automation;
const builtinDir = path.join(__dirname, '..', 'builtin', 'automations');
const readPreset = (name) => JSON.parse(fs.readFileSync(path.join(builtinDir, name), 'utf8').replace(/^\uFEFF/, ''));

function tempDir(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('reset_at 为 NULL 的限流记录按观察时间兜底过期，徽标可恢复健康', async (t) => {
  const root = tempDir(t, 'workbabby-rate-limit-');
  const store = createCreditUsageStore({ dbPath: path.join(root, 'usage.db'), profileId: 'workbuddy-cn' });
  const now = Date.UTC(2026, 11, 10, 12, 0, 0);
  const stale = now - 6 * 60 * 60 * 1000 - 1000;
  const base = { modelName: '', source: 'test', reasonCode: 6004, uid: 'account-a' };
  await store.saveModelRateLimit({ ...base, modelId: 'stale-null', resetAt: null, observedAt: stale });
  await store.saveModelRateLimit({ ...base, modelId: 'fresh-null', resetAt: null, observedAt: now - 60 * 1000 });
  await store.saveModelRateLimit({ ...base, modelId: 'future', resetAt: now + 3600 * 1000, observedAt: now - 60 * 1000 });
  await store.saveModelRateLimit({ ...base, modelId: 'expired', resetAt: now - 1000, observedAt: now - 60 * 1000 });
  await store.saveModelRateLimit({ ...base, uid: 'account-b', modelId: 'other-stale-null', observedAt: stale });
  const limits = await store.listModelRateLimits(['account-a'], now);
  assert.deepEqual(limits['account-a'].map((record) => record.modelId).sort(), ['fresh-null', 'future']);
  const other = await store.listModelRateLimits(['account-b'], now - 2 * 60 * 60 * 1000);
  assert.deepEqual(other['account-b'].map((record) => record.modelId), ['other-stale-null'], '未被查询的账号不参与清理');
  await store.saveModelRateLimit({ ...base, uid: 'account-c', modelId: 'only-stale-null', observedAt: stale });
  assert.equal((await store.listModelRateLimits(['account-c'], now))['account-c'], undefined, '全部过期不再返回');
});
test('waitUntil 内的会话来发送/创建任务被校验拒绝', () => {
  const makeTask = (steps) => ({
    schemaVersion: 3, id: 'wait-until-safety', name: '等待条件安全测试', enabled: true, trigger: { type: 'manual' },
    steps: [{ op: 'logic.waitUntil', timeoutMs: 1000, intervalMs: 100, steps, condition: { left: '{{vars.ready}}', operator: 'truthy' } }],
    onSuccess: [], onFailure: [],
  });
  assert.throws(() => validateTask(makeTask([{ op: 'session.send', message: 'hi' }])), /waitUntil/);
  assert.throws(() => validateTask(makeTask([{ op: 'session.create' }])), /waitUntil/);
  assert.throws(() => validateTask(makeTask([{ op: 'session.sendCurrent', message: 'hi' }])), /waitUntil/);
  assert.throws(() => validateTask(makeTask([{ op: 'session.cloudCreate', message: '1+1=' }])), /waitUntil/);
  assert.doesNotThrow(() => validateTask(makeTask([{ op: 'vars.set', key: 'ready', value: true }])));
});
test('内置任务默认开启，升级采用新定时并按产品改写请求域名与清理旧副本', (t) => {
  const root = tempDir(t, 'workbabby-builtin-');
  const file = path.join(builtinDir, 'buddy-travel.json');
  assert.equal(installBuiltinTask(root, file, PROFILES['workbuddy-cn']).status, 'installed');
  const storeFile = path.join(root, 'automations.json');
  const read = () => JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  let task = read().find((item) => item.id === 'daily-growth-and-buddy');
  assert.deepEqual([task.enabled, task.schedule.type], [true, 'detect']);
  assert.match(JSON.stringify(task.steps), /https:\/\/www\.workbuddy\.cn\/activity\/growth\/buddy\/info/);
  task.schedule = { type: 'interval', minutes: 10 };
  fs.writeFileSync(storeFile, JSON.stringify(read()));
  const markerFile = path.join(root, 'automation-builtins.json');
  const markers = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
  markers['daily-growth-and-buddy'].revision = 1;
  fs.writeFileSync(markerFile, JSON.stringify(markers));
  assert.equal(installBuiltinTask(root, file, PROFILES['workbuddy-cn']).status, 'upgraded');
  task = read().find((item) => item.id === 'daily-growth-and-buddy');
  assert.deepEqual([task.schedule.type, task.enabled], ['detect', true], '升级采用检测触发');
  const cnRoot = tempDir(t, 'workbabby-builtin-cn-');
  assert.equal(installBuiltinTask(cnRoot, file, PROFILES['codebuddy-cn']).status, 'installed');
  const cnTask = JSON.parse(fs.readFileSync(path.join(cnRoot, 'automations.json'), 'utf8')).find((item) => item.id === 'daily-growth-and-buddy');
  assert.match(JSON.stringify(cnTask.steps), /https:\/\/www\.codebuddy\.cn\/activity\/growth\/buddy\/info/);
  for (const name of fs.readdirSync(builtinDir)) assert.equal(readPreset(name).enabled, true, name + ' 必须默认开启');
});
test('按预设名单清理旧版内置任务，用户任务与接管条目保留且幂等', (t) => {
  const root = tempDir(t, 'workbabby-builtin-legacy-');
  const storeFile = path.join(root, 'automations.json');
  fs.writeFileSync(storeFile, JSON.stringify([
    { id: 'daily-account-checkin', name: '当前内置', schemaVersion: 3, enabled: true, steps: [] },
    { id: 'activity-close', name: '旧版关闭弹窗', schemaVersion: 3, enabled: false, steps: [] },
    { id: 'my-own-task', name: '用户自建', schemaVersion: 3, enabled: true, steps: [] },
    { id: 'adopted-task', name: '用户接管的内置', schemaVersion: 3, enabled: true, steps: [] },
  ]));
  fs.writeFileSync(path.join(root, 'automation-builtins.json'), JSON.stringify({
    'daily-account-checkin': { managed: true, revision: 2 },
    'activity-close': { managed: true, revision: 1 },
    'adopted-task': { managed: false },
  }));
  assert.deepEqual(removeUnlistedBuiltinTasks(root, ['daily-account-checkin']), ['activity-close']);
  assert.deepEqual(JSON.parse(fs.readFileSync(storeFile, 'utf8')).map((task) => task.id).sort(),
    ['adopted-task', 'daily-account-checkin', 'my-own-task']);
  assert.deepEqual(removeUnlistedBuiltinTasks(root, ['daily-account-checkin']), [], '清理是幂等的');
});
test('连续登录奖励任务结构合法，只装有两个国产产品，带每日闸门与请求冷却', () => {
  const streak = readPreset('daily-growth-streak-claim.json');
  assert.deepEqual([streak.id, streak.name, streak.enabled, streak.schemaVersion, streak.schedule.type],
    ['daily-growth-streak-claim', '每日领取连续登录奖励', true, 2, 'detect']);
  assert.equal(streak.trigger.type, 'clientLoaded');
  assert.deepEqual(streak.trigger.types, ['clientLoaded', 'panelOpened']);
  assert.equal(streak.trigger.oncePerNavigation, true);
  assert.doesNotThrow(() => validateTask(streak));
  const raw = JSON.stringify(streak);
  assert.match(raw, /https:\/\/www\.workbuddy\.cn\/activity\/growth\/streak/);
  assert.match(raw, /https:\/\/www\.workbuddy\.cn\/activity\/growth\/redeem/);
  for (const tier of ['7d', '14d', '28d']) assert.match(raw, new RegExp(`tier_${tier}_status`));
  assert.match(raw, /"key":"growthStreakClaimDay"|"key": "growthStreakClaimDay"/);
  assert.match(raw, /"scope":"account"|"scope": "account"/);
  assert.deepEqual(automation.builtinAutomationPresetFiles(PROFILES['workbuddy-cn']),
    ['close-buddy-popups.json', 'buddy-travel.json', 'daily-account-checkin.json', 'daily-growth-buddy-claim.json', 'daily-growth-streak-claim.json', 'daily-growth-blind-box.json', 'daily-growth-lottery.json', 'keep-accounts-active-hy3-skip-active-today.json']);
  assert.deepEqual(automation.builtinAutomationPresetFiles(PROFILES['codebuddy-cn']), automation.builtinAutomationPresetFiles(PROFILES['workbuddy-cn']));
  assert.deepEqual(automation.builtinAutomationPresetFiles(PROFILES['workbuddy-ai']), ['daily-account-checkin.json']);
  assert.deepEqual(automation.builtinAutomationPresetFiles(PROFILES['codebuddy-intl']), ['daily-account-checkin.json']);

  for (const [name, gateKey, retryKey] of [
    ['daily-account-checkin.json', '{{runtime.time.localDate}}', '{{vars.checkinRetryAt}}'],
    ['daily-growth-streak-claim.json', '{{runtime.time.localDate}}', '{{vars.growthStreakRetryAt}}'],
  ]) {
    const preset = readPreset(name);
    assert.doesNotThrow(() => validateTask(preset));
    assert.equal(preset.schedule.type, 'detect', name + ' 使用检测触发');
    const detectGate = preset.steps[0].steps[1];
    assert.deepEqual([detectGate.condition.left, detectGate.condition.right], ['{{runtime.time.epochMs}}', '{{vars.detectNextAt}}']);
    const gate = detectGate.else.find((step) => step.condition && step.condition.right === gateKey);
    assert.ok(gate, name + ' 必须先过每日闸门');
    const retryGate = gate.then[1];
    assert.deepEqual([retryGate.condition.operator, retryGate.condition.right], ['lt', retryKey], name + ' 失败走冷却');
    const attempt = retryGate.else.find((step) => step.op === 'logic.catch');
    const stateKey = name.startsWith('daily-growth') ? 'growthStreakRetryAt' : 'checkinRetryAt';
    assert.ok(retryGate.then.some((step) => step.op === 'state.set' && step.key === 'detectNextAt' && step.value === '{{vars.' + stateKey + '}}'), name + ' 冷却跳过时检测时间对齐冷却到期');
    if (name.startsWith('daily-growth')) {
      assert.ok(attempt.onError.some((step) => step.op === 'state.set' && step.key === stateKey));
      assert.deepEqual(attempt.onError.find((step) => step.op === 'value.number').values, ['{{runtime.time.epochMs}}', 1800000]);
      assert.ok(attempt.steps.some((step) => step.op === 'state.set' && step.key === 'detectNextAt' && step.value === '{{runtime.time.nextDayMs}}'), '成功后下次检测对齐次日零点');
      assert.ok(attempt.onError.some((step) => step.op === 'state.set' && step.key === 'detectNextAt'), '失败后检测时间对齐冷却');
    } else {
      // 签到遇网络未就绪只做 10 秒短冷却并由 daemon 自动重试，确定性失败才冷却 30 分钟。
      const branch = attempt.onError.find((step) => step.op === 'logic.if' && step.condition.left === '{{vars.checkin.transient}}');
      assert.ok(branch, '暂时性签到失败单独分支');
      assert.deepEqual(branch.then.find((step) => step.op === 'value.number').values, ['{{runtime.time.epochMs}}', 10000]);
      assert.deepEqual(branch.else.find((step) => step.op === 'value.number').values, ['{{runtime.time.epochMs}}', 1800000]);
      for (const side of [branch.then, branch.else]) {
        assert.ok(side.some((step) => step.op === 'state.set' && step.key === stateKey), '两个分支都写入冷却时间');
        assert.ok(side.some((step) => step.op === 'state.set' && step.key === 'detectNextAt' && step.value === '{{vars.' + stateKey + '}}'), '两个分支都对齐检测时间');
      }
      assert.ok(attempt.steps.some((step) => step.op === 'state.set' && step.key === 'detectNextAt' && step.value === '{{runtime.time.nextDayMs}}'), '签到成功后下次检测对齐次日零点');
    }
  }
  const travel = readPreset('buddy-travel.json');
  assert.equal(travel.schedule.type, 'detect');
  assert.doesNotThrow(() => validateTask(travel));
  const travelDetectGate = travel.steps[0].steps[1];
  assert.deepEqual([travelDetectGate.condition.left, travelDetectGate.condition.right], ['{{runtime.time.epochMs}}', '{{vars.detectNextAt}}']);
  const rawTravel = JSON.stringify(travel);
  assert.match(rawTravel, /"operator":"multiply","values":\["\{\{vars\.catStatus\.json\.data\.arrive_at\}\}",1000\]/, '旅行中按 arrive_at 精确计算下次检测');
  assert.match(rawTravel, /"values":\["\{\{vars\.arriveAtMs\}\}",3000\],"saveAs":"nextDetectAt"/, '到达后 3 秒触发领取');
  assert.doesNotMatch(rawTravel, /3300000/, '不再使用 55 分钟固定轮询冷却');
  assert.match(rawTravel, /"key":"detectNextAt","value":"\{\{runtime\.time\.nextDayMs\}\}"/, '次数用完与未领养时下次检测放到次日零点');
  assert.match(rawTravel, /"values":\["\{\{runtime\.time\.epochMs\}\}",300000\],"saveAs":"nextDetectAt"/, '失败后 5 分钟重试');
});
test('旧托管标记且任务不存在时 installBuiltinTask 直接重新安装并覆盖标记', (t) => {
  const file = path.join(builtinDir, 'daily-account-checkin.json');
  const preset = readPreset('daily-account-checkin.json');
  // 旧格式布尔 true（国内版守住旧清场标记的场景）与托管对象标记（国际版新增分发）
  // 都只是程序侧遗留标记，且任务本体不存在，入口应直接安装并写成新的托管对象标记。
  for (const [profileId, marker] of [
    ['workbuddy-ai', { managed: true, revision: 3, contentHash: 'old' }],
    ['workbuddy-cn', true],
  ]) {
    const root = tempDir(t, 'workbabby-builtin-readmit-');
    const markerFile = path.join(root, 'automation-builtins.json');
    fs.writeFileSync(markerFile, JSON.stringify({ [preset.id]: marker }));
    assert.equal(installBuiltinTask(root, file, PROFILES[profileId]).status, 'installed', profileId + ' 任务缺失时旧托管标记不再挡住安装');
    const task = JSON.parse(fs.readFileSync(path.join(root, 'automations.json'), 'utf8')).find((item) => item.id === preset.id);
    assert.equal(task.enabled, true, '签到模板装上后默认开启');
    const written = JSON.parse(fs.readFileSync(markerFile, 'utf8'))[preset.id];
    assert.equal(written.managed, true, '旧标记被覆盖为新的托管对象标记');
    assert.equal(written.revision, preset.revision, '标记记录当前模板 revision');
    assert.match(String(written.contentHash || ''), /^[0-9a-f]{64}$/, '标记记录模板内容哈希');
    assert.ok(written.templateScheduleHash && written.templateTriggerHash, '标记记录模板调度与触发哈希');
    assert.equal(reAdmitBuiltinTask(root, preset.id), false, '任务已存在时 reAdmit 不得动标记');
  }
});
test('任务已存在时旧布尔标记的升级语义不受入口改动影响', (t) => {
  const file = path.join(builtinDir, 'daily-account-checkin.json');
  const preset = readPreset('daily-account-checkin.json');
  const root = tempDir(t, 'workbabby-builtin-legacy-upgrade-');
  const profile = PROFILES['workbuddy-cn'];
  assert.equal(installBuiltinTask(root, file, profile).status, 'installed');
  const markerFile = path.join(root, 'automation-builtins.json');
  // 回退成旧版「只有布尔 true」的标记：任务本体内容未改，仍应走升级而不是被当成用户改动。
  fs.writeFileSync(markerFile, JSON.stringify({ [preset.id]: true }));
  assert.equal(installBuiltinTask(root, file, profile).status, 'upgraded', '任务已存在且内容未改时旧布尔标记照旧升级');
  const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'))[preset.id];
  assert.equal(marker.managed, true);
  assert.equal(marker.revision, preset.revision);
  const tasks = JSON.parse(fs.readFileSync(path.join(root, 'automations.json'), 'utf8'));
  assert.equal(tasks.filter((item) => item.id === preset.id).length, 1, '升级不新建重复任务');
});

test('非托管标记（墓碑或缺少 managed:true 的对象）且任务不存在时仍跳过不复活', (t) => {
  const file = path.join(builtinDir, 'daily-account-checkin.json');
  for (const marker of [{ managed: false }, { revision: 2, contentHash: 'x' }, false, null, 'legacy']) {
    const root = tempDir(t, 'workbabby-builtin-tombstone-');
    fs.writeFileSync(path.join(root, 'automation-builtins.json'), JSON.stringify({ 'daily-account-checkin': marker }));
    assert.equal(installBuiltinTask(root, file, PROFILES['workbuddy-cn']).status, 'skipped', '非托管标记不得被当成旧托管标记: ' + JSON.stringify(marker));
    assert.equal(fs.existsSync(path.join(root, 'automations.json')), false, '不写入任何任务');
    const markers = JSON.parse(fs.readFileSync(path.join(root, 'automation-builtins.json'), 'utf8'));
    assert.deepEqual(markers['daily-account-checkin'], marker, '原标记保持原样');
    assert.equal(reAdmitBuiltinTask(root, 'daily-account-checkin'), false, 'reAdmit 也不复活用户侧标记');
  }
});
test('CodeBabby 拒绝为 session.create 指定工作目录，协议文案按产品如实说明', () => {
  const task = (step, wrapper) => ({
    schemaVersion: 3, id: 'cwd-capability', name: '工作目录能力校验', enabled: true, trigger: { type: 'manual' },
    steps: [wrapper ? { op: wrapper, steps: [{ op: 'session.create', message: '你好', ...step }] } : { op: 'session.create', message: '你好', ...step }],
    onSuccess: [], onFailure: [],
  });
  assert.doesNotThrow(() => validateTask(task({ cwd: '/tmp/project' })));
  assert.doesNotThrow(() => validateTask(task({ workspace: 'project' }), 'workbuddy-ai'));
  for (const profileId of ['codebuddy-cn', 'codebuddy-intl']) {
    for (const step of [{ cwd: '/tmp/project' }, { workspace: 'project' }, { cwd: '' }, { cwd: '/tmp/project', workspace: 'project' }]) {
      assert.throws(() => validateTask(task(step), profileId), /不支持为自动化新会话指定工作目录或工作区/);
    }
    assert.throws(() => validateTask(task({ cwd: '/tmp/project' }, 'logic.sequence'), profileId), /不支持为自动化新会话指定工作目录或工作区/);
    assert.doesNotThrow(() => validateTask(task({}), profileId), '不指定目录的 session.create 仍然可用');
  }
  const zhCn = capabilityText('zh', 'codebuddy-cn');
  assert.match(zhCn, /不支持为 session\.create 指定 cwd 或 workspace/);
  assert.doesNotMatch(zhCn, /"cwd": "\/Users\/me\/project"/);
  const enIntl = capabilityText('en', 'codebuddy-intl');
  assert.match(enIntl, /does not support cwd or workspace/);
  assert.doesNotMatch(enIntl, /"cwd": "\/Users\/me\/project"/);
  assert.match(capabilityText('zh', 'workbuddy-cn'), /"cwd": "\/Users\/me\/project"/);
  assert.ok(CAPABILITIES.find((entry) => entry.id === 'session.create').example.cwd, '能力清单示例保留 cwd');
});
test('国际版协议按能力矩阵裁剪：两个国际版保留签到，CodeBabby 国际版不宣称成长', () => {
  const task = (steps) => ({
    schemaVersion: 3, id: 'capability-gate-test', name: '能力门禁测试', enabled: true, trigger: { type: 'manual' }, steps, onSuccess: [], onFailure: [],
  });
  const ai = 'workbuddy-ai';
  assert.doesNotThrow(() => validateTask(task([{ op: 'account.checkin' }]), ai));
  assert.doesNotThrow(() => validateTask(task([{ op: 'account.status', fields: ['checkin.today'] }]), ai));
  assert.throws(() => validateTask(task([{ op: 'account.status', fields: ['activity.today'] }]), ai), /当前客户端不支持成长活跃查询/);
  assert.throws(() => validateTask(task([{ op: 'account.status', fields: ['activity.streak'] }]), ai), /当前客户端不支持成长活跃查询/);
  for (const lang of ['zh', 'en']) assert.doesNotMatch(capabilityText(lang, ai), /activity\.today|activity\.streak/);
  assert.deepEqual(automation.accountStatusCapability(ai).example.fields, ['checkin.today']);
  assert.match(automation.agentExamples(ai)[0].titleZh, /积分/);
  assert.doesNotMatch(JSON.stringify(automation.agentExamples(ai)), /活跃天数|连续活跃|activity streak|active days/i);

  const intl = 'codebuddy-intl';
  assert.doesNotThrow(() => validateTask(task([{ op: 'account.checkin' }]), intl));
  assert.doesNotThrow(() => validateTask(task([{ op: 'account.status', fields: ['checkin.today'] }]), intl));
  assert.throws(() => validateTask(task([{ op: 'account.status', fields: ['activity.today'] }]), intl), /当前客户端不支持成长活跃查询/);
  assert.doesNotThrow(() => validateTask(task([{ op: 'account.status', fields: ['credits'] }]), intl));
  for (const lang of ['zh', 'en']) {
    const text = capabilityText(lang, intl);
    assert.match(text, /account\.checkin/);
    assert.match(text, /checkin\.today/);
    assert.doesNotMatch(text, /activity\.today|activity\.streak/);
  }
  assert.deepEqual(automation.accountStatusCapability(intl).example.fields, ['checkin.today']);
  assert.match(automation.agentExamples(intl)[0].titleZh, /积分/);
  assert.doesNotMatch(JSON.stringify(automation.agentExamples(intl)), /活跃天数|连续活跃|activity streak|active days/i);

  for (const profileId of ['workbuddy-cn', 'codebuddy-cn']) {
    assert.doesNotThrow(() => validateTask(task([{ op: 'account.checkin' }]), profileId));
    assert.doesNotThrow(() => validateTask(task([{ op: 'account.status', fields: ['checkin.today', 'activity.today'] }]), profileId));
    assert.match(capabilityText('zh', profileId), /账号状态字段 checkin\.today activity\.today activity\.streak credits/);
    assert.match(automation.agentExamples(profileId)[0].titleZh, /活跃天数/);
  }
});
test('成长盲盒与抽奖自动化默认开启，校验通过且使用官方接口与账号级检测', (t) => {
  for (const [file, id, name, endpoint, retryKey] of [
    ['daily-growth-blind-box.json', 'daily-growth-blind-box', '自动开启成长盲盒', '/v2/activity/growth/buddy/open', 'growthBlindBoxRetryAt'],
    ['daily-growth-lottery.json', 'daily-growth-lottery', '自动使用成长抽奖机会', '/v2/activity/growth/lottery/draw', 'growthLotteryRetryAt'],
  ]) {
    const preset = readPreset(file);
    assert.deepEqual([preset.id, preset.name, preset.enabled, preset.schedule.type], [id, name, true, 'detect']);
    assert.equal(preset.revision, 2, file + ' 默认开启改版必须升 revision 触发存量升级');
    assert.doesNotThrow(() => validateTask(preset, 'workbuddy-cn'));
    assert.doesNotThrow(() => validateTask(preset, 'codebuddy-cn'));
    const raw = JSON.stringify(preset);
    assert.ok(raw.includes('https://www.workbuddy.cn' + endpoint), file + ' 调用官方接口');
    assert.match(raw, new RegExp(`"key":"${retryKey}"|"key": "${retryKey}"`));
    assert.match(raw, /"key":"detectNextAt"|"key": "detectNextAt"/);
  }
  assert.match(JSON.stringify(readPreset('daily-growth-lottery.json')), /client_token/);
  const root = tempDir(t, 'workbabby-builtin-growth-actions-');
  for (const file of ['daily-growth-blind-box.json', 'daily-growth-lottery.json']) {
    assert.equal(installBuiltinTask(root, path.join(builtinDir, file), PROFILES['workbuddy-cn']).status, 'installed');
  }
  const stored = JSON.parse(fs.readFileSync(path.join(root, 'automations.json'), 'utf8'));
  for (const id of ['daily-growth-blind-box', 'daily-growth-lottery']) {
    assert.equal(stored.find((item) => item.id === id).enabled, true, id + ' 安装后默认开启');
  }
});
test('成长盲盒与抽奖旧托管副本升级时一次性默认开启，此后开关仍归用户', (t) => {
  const root = tempDir(t, 'workbabby-builtin-growth-flip-');
  const fileFor = (id) => path.join(builtinDir, id === 'daily-growth-blind-box' ? 'daily-growth-blind-box.json' : 'daily-growth-lottery.json');
  const ids = ['daily-growth-blind-box', 'daily-growth-lottery'];
  const storeFile = path.join(root, 'automations.json');
  const markerFile = path.join(root, 'automation-builtins.json');
  const readStore = () => JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  const readMarkers = () => JSON.parse(fs.readFileSync(markerFile, 'utf8'));
  for (const id of ids) {
    assert.equal(installBuiltinTask(root, fileFor(id), PROFILES['workbuddy-cn']).status, 'installed');
  }
  // 模拟旧版本托管副本：内容未改 但仍是默认关闭的 revision 1
  const store = readStore();
  for (const id of ids) store.find((item) => item.id === id).enabled = false;
  fs.writeFileSync(storeFile, JSON.stringify(store));
  const markers = readMarkers();
  for (const id of ids) markers[id].revision = 1;
  fs.writeFileSync(markerFile, JSON.stringify(markers));
  for (const id of ids) {
    assert.equal(installBuiltinTask(root, fileFor(id), PROFILES['workbuddy-cn']).status, 'upgraded');
    assert.equal(readStore().find((item) => item.id === id).enabled, true, id + ' 升级时一次性默认开启');
    assert.equal(readMarkers()[id].revision, 2, id + ' 升级后标记对齐新 revision');
  }
  // 升级完成后再关闭 重复安装不得再改写用户开关
  const after = readStore();
  for (const id of ids) after.find((item) => item.id === id).enabled = false;
  fs.writeFileSync(storeFile, JSON.stringify(after));
  for (const id of ids) {
    assert.equal(installBuiltinTask(root, fileFor(id), PROFILES['workbuddy-cn']).status, 'skipped');
    assert.equal(readStore().find((item) => item.id === id).enabled, false, id + ' 升级后的开关仍由用户控制');
  }
});
