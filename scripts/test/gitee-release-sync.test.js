'use strict';

// Gitee 发行版同步：下载口径、资产筛选、配额、清理与只读判定。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  DEFAULT_REPO, CHECKSUM_ASSET, MIRROR_NOTICE, isManagedAssetName, parsePlatforms,
  giteeDownloadRoot, expectedAssetUrl, redact,
  uploadAttachment, checkSyncNeeded, selectAssets, assertBudget, planPrune,
  appendMirrorNotice, runSync, verifyAnonymous, parseArgs,
} = require('../gitee-release-sync.js');
const { validateAssetUrl, releaseVersion, compareVersions } = require('../update-service.js');
const {
  forceMirrorGithubToGitee, triggerGiteeRemoteMirrorPull,
  parseArgs: parsePublishArgs, main: publishMain,
} = require('../gitee-publish-local.js');

const root = path.join(__dirname, '..', '..');
const readSource = (...segments) => fs.readFileSync(path.join(root, ...segments), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const VERSION = '5.2.0.10';
const TAG = 'v' + VERSION;
const PRODUCTS = ['WorkBabby-CN', 'WorkBabby-AI', 'CodeBabby-CN', 'CodeBabby-AI'];
const ALL_ASSETS = [
  ...PRODUCTS.flatMap((p) => [`${p}-Setup-${VERSION}.exe`, `${p}-Portable-${VERSION}.zip`, `${p}-Runtime-${VERSION}.zip`]),
  ...PRODUCTS.flatMap((p) => ['amd64', 'arm64'].map((arch) => `${p}_${VERSION}_${arch}.deb`)),
  ...PRODUCTS.map((p) => `${p.toLowerCase()}-${VERSION}.dmg`),
  'update-manifest.json', CHECKSUM_ASSET,
];

test('资产筛选按平台与版本，只取受管文件', () => {
  const win = selectAssets(ALL_ASSETS, { version: VERSION, platforms: 'windows' });
  assert.equal(win.uploads.length, 14);
  const windows = win.uploads.filter((name) => name !== CHECKSUM_ASSET && name !== 'update-manifest.json');
  assert.equal(windows.length, 12);
  windows.forEach((name) => assert.match(name, /-(?:Setup|Portable|Runtime)-5\.2\.0\.10\.(?:exe|zip)$/i));
  assert.ok(win.uploads.includes('update-manifest.json'));
  assert.ok(!win.uploads.some((name) => /\.(?:deb|dmg)$/.test(name)));
  const count = (platforms, ext) => selectAssets(ALL_ASSETS, { version: VERSION, platforms })
    .uploads.filter((name) => name.endsWith(ext)).length;
  assert.equal(count('linux', '.deb'), 8);
  assert.equal(count('macos', '.dmg'), 4);
  assert.equal(selectAssets(ALL_ASSETS, { version: VERSION, platforms: 'windows,linux,macos' }).uploads.length, 26);
  const extra = ALL_ASSETS.concat(['workbabby-Setup-5.2.0.9.exe', 'build-win.log', 'M87shaonv-workbabby-v5.2.0.10.zip']);
  const filtered = selectAssets(extra, { version: VERSION, platforms: 'windows' });
  assert.ok(!filtered.uploads.includes('workbabby-Setup-5.2.0.9.exe') && !filtered.uploads.includes('build-win.log'));
  assert.ok(filtered.ignored.includes('M87shaonv-workbabby-v5.2.0.10.zip'));
  const delta = PRODUCTS.map((p) => p + '-Delta-' + VERSION + '.zip');
  const withDelta = selectAssets(ALL_ASSETS.concat(delta), { version: VERSION, platforms: 'windows' });
  assert.equal(withDelta.uploads.filter((name) => name.includes('-Delta-')).length, 4, 'Delta 资产纳入 Gitee 镜像');
  for (const name of delta) assert.equal(isManagedAssetName(name, VERSION), true);
  assert.ok(withDelta.uploads.includes(delta[0]));
});
test('配额守卫按实际体积拦截超额上传', () => {
  const files = ALL_ASSETS.map((name) => ({
    name,
    size: name.endsWith('.dmg') ? 79 * 1024 * 1024 : name.endsWith('.deb') ? 35 * 1024 * 1024
      : name.includes('-Setup-') ? 29 * 1024 * 1024 : name.includes('-Portable-') ? 41 * 1024 * 1024
        : name.includes('-Runtime-') ? 2 * 1024 * 1024 : 4096,
  }));
  assert.throws(() => assertBudget(files, 600 * 1024 * 1024), (e) => e.quota === true && /附件预算/.test(e.message));
  const windows = files.filter((f) => isManagedAssetName(f.name, VERSION) &&
    (f.name === CHECKSUM_ASSET || (!f.name.endsWith('.deb') && !f.name.endsWith('.dmg'))));
  assert.ok(assertBudget(windows) < 300 * 1024 * 1024);
  const mirrored = assertBudget(files.filter((f) => isManagedAssetName(f.name, VERSION) && !f.name.endsWith('.deb')));
  assert.ok(mirrored > 550 * 1024 * 1024 && mirrored < 650 * 1024 * 1024);
  assert.throws(() => assertBudget([{ name: 'workbabby-Portable-5.2.0.10.zip', size: 120 * 1024 * 1024 }]), (e) => e.quota === true && /100MB/.test(e.message));
});
test('清理旧版本整条发行版，保留当前版本与源码包', () => {
  const downloadRoot = giteeDownloadRoot(DEFAULT_REPO, TAG);
  const releases = [
    { id: 10, tag_name: 'v5.2.0.10', assets: [{ id: 1, name: 'workbabby-Setup-5.2.0.10.exe', browser_download_url: downloadRoot + '/workbabby-Setup-5.2.0.10.exe' }] },
    { id: 9, tag_name: 'v5.2.0.9', assets: [{ id: 2, name: 'workbabby-Setup-5.2.0.9.exe' }, { id: 3, name: 'SHA256SUMS.txt' }, { id: 6, name: 'WorkBabby-CN-Delta-5.2.0.9.zip' }, { id: 4, name: 'M87monster-workbabby-v5.2.0.9.zip' }] },
    { id: 8, tag_name: 'v5.2.0.8', assets: [{ id: 5, name: 'workbabby-Portable-5.2.0.8.zip' }] },
  ];
  const opts = { keep: 1, currentReleaseId: 10, versionOf: releaseVersion, compareVersions };
  const deletions = planPrune(releases, opts);
  assert.deepEqual(deletions.map((item) => item.tag), ['v5.2.0.9', 'v5.2.0.8']);
  assert.deepEqual(deletions[0].assets.map((asset) => asset.name), ['workbabby-Setup-5.2.0.9.exe', 'SHA256SUMS.txt', 'WorkBabby-CN-Delta-5.2.0.9.zip']);
  assert.deepEqual(planPrune(releases, { ...opts, keep: 2 }).map((item) => item.tag), ['v5.2.0.8']);
});
test('说明、参数与脱敏', () => {
  const daemon = readSource('scripts/daemon.js');
  assert.ok(daemon.includes(`const UPDATE_GITEE_REPO = process.env.WBSWITCH_GITEE_REPO || '${DEFAULT_REPO}'`));
  assert.ok(daemon.includes('downloadRoot: `https://gitee.com/${UPDATE_GITEE_REPO}/releases/download`'));
  assert.equal(validateAssetUrl(expectedAssetUrl(DEFAULT_REPO, TAG, 'x.zip')), true);
  const once = appendMirrorNotice('修复', ['windows']);
  assert.ok(once.includes(MIRROR_NOTICE));
  assert.equal(appendMirrorNotice(once, ['windows']), once); assert.equal(appendMirrorNotice('', ['windows']), MIRROR_NOTICE);
  assert.equal(redact('token=abcdef1234567890', 'abcdef1234567890'), 'token=***'); assert.throws(() => parsePlatforms('windows,ios'), /未知平台/);
  assert.equal(parseArgs([]).platforms, 'windows');
  // Gitee 只镜像 Windows：macOS dmg 单文件超 100MB，连同 Linux deb 会把 1GB 总量顶破。
  assert.match(MIRROR_NOTICE, /仅提供 Windows 安装包/);
  assert.match(MIRROR_NOTICE, /macOS 与 Linux 安装包请在 GitHub Releases 下载/);
  const defaultUploads = selectAssets(ALL_ASSETS, { version: VERSION, platforms: parseArgs([]).platforms }).uploads;
  assert.equal(defaultUploads.length, 14, '默认只上传 Windows 12 个安装包与说明文件');
  assert.ok(!defaultUploads.some((name) => /\.(?:dmg|deb)$/.test(name)), '默认不上传 macOS dmg 与 Linux deb');
});
function temporaryDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbabby-gitee-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function writeAssets(dir, names, size) {
  return names.map((name) => {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, Buffer.alloc(size || 8));
    return { name, path: filePath, size: size || 8 };
  });
}
function syncOptions(files, fetchImpl, extra) {
  return {
    repo: DEFAULT_REPO, tag: TAG, version: VERSION, token: 'test-token', files,
    platforms: 'windows', keep: 1, body: '说明', target: 'abc1234', fetchImpl, log: () => {}, ...extra,
  };
}
function fakeFetch(state) {
  const calls = [];
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const fetchImpl = async (url, init) => {
    const method = (init && init.method) || 'GET';
    const apiPath = (url instanceof URL ? url : new URL(String(url))).pathname.replace('/api/v5/repos/' + state.repo, '');
    calls.push({ method, path: apiPath });
    const assets = state.release && state.release.assets;
    if (method === 'GET' && apiPath === '/releases/tags/' + encodeURIComponent(state.tag)) return state.release ? respond(200, state.release) : respond(404, { message: 'Not Found' });
    if (method === 'GET' && apiPath === '/releases') return respond(200, state.releases || []);
    if (method === 'GET' && apiPath === '/releases/100/attach_files') return respond(200, (assets || []).slice());
    if (method === 'POST' && apiPath === '/releases') { state.release = { id: 100, tag_name: state.tag, assets: [] }; state.releases = [state.release].concat(state.releases || []); return respond(201, state.release); }
    if (method === 'POST' && apiPath === '/releases/100/attach_files') {
      const file = init && init.body && typeof init.body.get === 'function' ? init.body.get('file') : null;
      const name = file && file.name ? file.name : 'uploaded';
      assets.push({ id: 200 + assets.length, name, browser_download_url: expectedAssetUrl(state.repo, state.tag, name) });
      return respond(201, assets[assets.length - 1]);
    }
    if (method === 'DELETE' && /^\/releases\/\d+\/attach_files\/\d+$/.test(apiPath)) { (state.deleted = state.deleted || []).push(Number(apiPath.split('/').pop())); return respond(204); }
    if (method === 'DELETE' && /^\/releases\/\d+$/.test(apiPath)) {
      if (state.deleteReleaseFails) return respond(405, { message: 'not allowed' });
      const id = Number(apiPath.split('/').pop()); (state.deletedReleases = state.deletedReleases || []).push(id);
      state.releases = (state.releases || []).filter((item) => item.id !== id); return respond(204);
    }
    if (method === 'PATCH') {
      if (state.patchFails) return respond(400, { message: 'target_commitish mismatch' });
      return respond(200, state.release);
    }
    return respond(404, { message: 'unexpected ' + method + ' ' + apiPath });
  };
  return { fetchImpl, calls };
}

test('首次同步创建发行版，重跑跳过已有附件', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workbabby-Setup-5.2.0.10.exe', 'workbabby-Portable-5.2.0.10.zip', CHECKSUM_ASSET]);
  const state = { repo: DEFAULT_REPO, tag: TAG, release: null, releases: [] };
  const { fetchImpl, calls } = fakeFetch(state);
  const summary = await runSync(syncOptions(files, fetchImpl));
  assert.equal(summary.created, true);
  assert.equal(summary.uploaded.length, 3);
  assert.equal(summary.releaseId, 100);
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/releases'));
  const second = await runSync(syncOptions(files, fetchImpl));
  assert.equal(second.created, false);
  // SHA256SUMS.txt 体积很小且必须覆盖，避免同体积内容变化时 Gitee 留下旧哈希。
  assert.deepEqual(second.uploaded, [CHECKSUM_ASSET]);
  assert.deepEqual(second.replaced, [CHECKSUM_ASSET]);
  assert.equal(second.skipped.length, 2);
});
test('旧版本整条清理，删除不可用时降级删附件', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  const current = { id: 100, tag_name: TAG, assets: [{ id: 1, name: 'workbabby-Setup-5.2.0.10.exe' }] };
  const older = [
    { id: 99, tag_name: 'v5.2.0.9', assets: [{ id: 77, name: 'workbabby-Setup-5.2.0.9.exe' }] },
    { id: 98, tag_name: 'v5.2.0.8', assets: [{ id: 5, name: 'workbabby-Portable-5.2.0.8.zip' }] },
  ];
  const state = { repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current, ...older] };
  const summary = await runSync(syncOptions(files, fakeFetch(state).fetchImpl));
  assert.deepEqual(state.deletedReleases, [99, 98]);
  assert.deepEqual(summary.pruned, ['v5.2.0.9', 'v5.2.0.8']);
  assert.equal(state.deleted, undefined);
  const fallback = { repo: DEFAULT_REPO, tag: TAG, release: { id: 100, tag_name: TAG, assets: [{ id: 1, name: 'workbabby-Setup-5.2.0.10.exe' }] }, deleteReleaseFails: true };
  fallback.releases = [fallback.release, ...older];
  const second = await runSync(syncOptions(files, fakeFetch(fallback).fetchImpl));
  assert.deepEqual(fallback.deleted, [77, 5]);
  assert.deepEqual(second.pruned, ['v5.2.0.9/workbabby-Setup-5.2.0.9.exe', 'v5.2.0.8/workbabby-Portable-5.2.0.8.zip']);
});
test('同名附件体积变化删了重传，缺失附件补传', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET], 16);
  const current = { id: 100, tag_name: TAG, assets: [{ id: 11, name: 'workbabby-Setup-5.2.0.10.exe', size: 8 }, { id: 12, name: CHECKSUM_ASSET, size: 16 }] };
  const state = { repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current] };
  const { fetchImpl } = fakeFetch(state);
  const summary = await runSync(syncOptions(files, fetchImpl));
  assert.deepEqual(summary.replaced, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  assert.deepEqual(summary.uploaded, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  assert.deepEqual(summary.skipped, []);
  assert.deepEqual(state.deleted, [11, 12]);
  const dmg = writeAssets(dir, ['workbabby-5.2.0.10.dmg'], 24).concat(writeAssets(dir, [CHECKSUM_ASSET], 16));
  // dmg 与 SHA256SUMS 都是本次 files：已有 Setup 命中跳过，SHA256SUMS 永远覆盖上传。
  const addOn = await runSync(syncOptions(dmg, fetchImpl, { platforms: 'windows,macos' }));
  assert.deepEqual(addOn.uploaded.sort(), ['SHA256SUMS.txt', 'workbabby-5.2.0.10.dmg'].sort());
});
test('强制覆盖时同名同体积附件也删掉重传', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET], 16);
  const current = { id: 100, tag_name: TAG, assets: [{ id: 11, name: 'workbabby-Setup-5.2.0.10.exe', size: 16 }, { id: 12, name: CHECKSUM_ASSET, size: 16 }] };
  const state = { repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current] };
  const summary = await runSync(syncOptions(files, fakeFetch(state).fetchImpl, { replaceExisting: true }));
  assert.deepEqual(summary.replaced, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  assert.deepEqual(summary.uploaded, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  assert.deepEqual(state.deleted, [11, 12]);
});
test('发行版 PATCH 失败时只删发行版保留 git 标签并重建', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workbabby-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  const current = { id: 100, tag_name: TAG, assets: [] };
  const state = { repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current], patchFails: true };
  const { fetchImpl, calls } = fakeFetch(state);
  const summary = await runSync(syncOptions(files, fetchImpl));
  assert.equal(summary.created, true);
  assert.deepEqual(state.deletedReleases, [100]);
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/releases'), '按同一标签重建发行版');
  assert.equal(summary.uploaded.length, 2);
  await assert.rejects(
    runSync(syncOptions(files, fakeFetch({ repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current], patchFails: true }).fetchImpl, { recreateOnUpdateFailure: false })),
    /更新 Gitee 发行版 失败/
  );
});
test('缺少校验文件时拒绝同步', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workbabby-Setup-5.2.0.10.exe']);
  await assert.rejects(runSync(syncOptions(files, fakeFetch({ repo: DEFAULT_REPO, tag: TAG, release: null, releases: [] }).fetchImpl)), /SHA256SUMS\.txt/);
});
test('匿名校验要求资产公开可读且下载地址逐字一致', async () => {
  const asset = (name, browser_download_url) => ({ name, browser_download_url });
  const good = {
    tag_name: TAG,
    assets: [
      asset('workbabby-Setup-5.2.0.10.exe', expectedAssetUrl(DEFAULT_REPO, TAG, 'workbabby-Setup-5.2.0.10.exe')),
      asset('M87monster-workbabby-v5.2.0.10.zip', 'https://gitee.com/M87monster/WorkBabby/archive/refs/tags/v5.2.0.10.zip'),
    ],
  };
  const run = (release) => verifyAnonymous({
    repo: DEFAULT_REPO, tag: TAG, expected: ['workbabby-Setup-5.2.0.10.exe'],
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(release) }),
  });
  assert.equal((await run(good)).root, giteeDownloadRoot(DEFAULT_REPO, TAG));
  await assert.rejects(run({ tag_name: TAG, assets: [] }), /匿名读取缺少/);
  await assert.rejects(run({ tag_name: TAG, assets: [asset('workbabby-Setup-5.2.0.10.exe', 'https://example.com/x.exe')] }), /下载地址与更新口径不一致/);
});
test('真实上传走流式 multipart', async (t) => {
  const dir = temporaryDir(t);
  const name = 'workbabby-Portable-5.2.0.10.zip';
  const filePath = path.join(dir, name);
  const payload = Buffer.alloc(128 * 1024, 7);
  fs.writeFileSync(filePath, payload);
  let received = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received = { headers: req.headers, body: Buffer.concat(chunks) };
      res.writeHead(201);
      res.end(JSON.stringify({ browser_download_url: expectedAssetUrl(DEFAULT_REPO, TAG, name) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const result = await uploadAttachment({ api: `http://127.0.0.1:${server.address().port}/api/v5`, repo: DEFAULT_REPO, releaseId: 100, token: 'test-token', name, filePath });
  assert.equal(result.browser_download_url, expectedAssetUrl(DEFAULT_REPO, TAG, name));
  assert.match(received.headers['content-type'], /^multipart\/form-data; boundary=/);
  const text = received.body.toString('latin1');
  assert.match(text, /name="access_token"\r\n\r\ntest-token/);
  assert.match(text, /name="file"; filename="workbabby-Portable-5\.2\.0\.10\.zip"/); assert.ok(received.body.includes(payload));
});
function expectedFile(t, assets) {
  const dir = temporaryDir(t);
  const file = path.join(dir, 'github-release.json');
  fs.writeFileSync(file, JSON.stringify({ assets }));
  return file;
}

test('只读判定：缺附件、体积变化、齐全、无发行版与强制模式', async (t) => {
  const base = { repo: DEFAULT_REPO, tag: TAG, version: VERSION, platforms: 'windows' };
  const expected = [{ name: 'workbabby-Setup-5.2.0.10.exe', size: 100 }, { name: 'workbabby-Portable-5.2.0.10.zip', size: 50 }, { name: 'WorkBabby_5.2.0.10_amd64.deb', size: 999 }, { name: CHECKSUM_ASSET, size: 10 }];
  const file = expectedFile(t, expected);
  const remote = (assets) => fakeFetch({ repo: DEFAULT_REPO, tag: TAG, release: assets ? { id: 1, tag_name: TAG, assets } : null }).fetchImpl;
  const missing = await checkSyncNeeded({ ...base, expectedFile: file, fetchImpl: remote([{ name: CHECKSUM_ASSET, size: 10 }]) });
  assert.equal(missing.needed, true);
  assert.deepEqual(missing.missing.sort(), ['workbabby-Portable-5.2.0.10.zip', 'workbabby-Setup-5.2.0.10.exe']);
  assert.equal(missing.expected, 3);
  const complete = expected.slice(0, 1).concat(expected[3]);
  const completeFile = expectedFile(t, complete);
  const ok = await checkSyncNeeded({ ...base, expectedFile: completeFile, fetchImpl: remote(complete) });
  assert.equal(ok.reason, 'complete'); assert.equal(ok.needed, false);
  const absent = await checkSyncNeeded({ ...base, expectedFile: completeFile, fetchImpl: remote(null) });
  assert.equal(absent.reason, 'gitee-release-missing');
  const forced = await checkSyncNeeded({ ...base, expectedFile: completeFile, replaceExisting: true, fetchImpl: async () => { throw new Error('不应请求'); } });
  assert.equal(forced.reason, 'force');
  const stale = await checkSyncNeeded({ ...base, expectedFile: completeFile, fetchImpl: remote([{ name: 'workbabby-Setup-5.2.0.10.exe', size: 90 }, expected[3]]) });
  assert.equal(stale.reason, 'assets-missing-or-stale'); assert.equal(stale.needed, true);
});

// 以下覆盖本地一键发布链路的 GitHub → Gitee 强制引用同步与覆盖发布。
test('GitHub → Gitee 强制引用同步覆盖分叉分支与已有标签，无需手工删标签', (t) => {
  const dir = temporaryDir(t);
  const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const github = path.join(dir, 'github.git');
  const gitee = path.join(dir, 'gitee.git');
  const local = path.join(dir, 'local');
  const other = path.join(dir, 'other');
  fs.mkdirSync(local); fs.mkdirSync(other);
  git(dir, ['init', '-q', '--bare', github]); git(dir, ['init', '-q', '--bare', gitee]);
  const initWork = (cwd) => {
    git(cwd, ['init', '-q']); git(cwd, ['config', 'user.email', 'test@example.test']); git(cwd, ['config', 'user.name', 'Test']);
  };
  const commit = (cwd, name) => {
    fs.writeFileSync(path.join(cwd, 'file.txt'), name); git(cwd, ['add', 'file.txt']);
    git(cwd, ['commit', '-q', '-m', name]); return git(cwd, ['rev-parse', 'HEAD']);
  };
  initWork(local);
  const base = commit(local, 'base');
  git(local, ['tag', 'v1', base]);
  git(local, ['push', '-q', github, 'HEAD:refs/heads/master', 'refs/tags/v1']);
  git(local, ['push', '-q', gitee, 'HEAD:refs/heads/master', 'refs/tags/v1']);
  git(other, ['clone', '-q', gitee, '.']);
  git(other, ['config', 'user.email', 'test@example.test']); git(other, ['config', 'user.name', 'Test']);
  const giteeAhead = commit(other, 'gitee-ahead');
  git(other, ['tag', '-f', 'v1', giteeAhead]);
  git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/master', '+refs/tags/v1:refs/tags/v1', 'HEAD:refs/tags/gitee-only']);
  const githubHead = commit(local, 'github-new');
  git(local, ['tag', 'v2', githubHead]);
  git(local, ['push', '-q', github, 'HEAD:refs/heads/master', 'refs/tags/v2']);
  const opts = { githubUrl: github, repoUrl: gitee, login: 'x', token: 'y', cwd: local, log: () => {}, env: {} };
  const synced = forceMirrorGithubToGitee(opts);
  assert.deepEqual(synced.updatedBranches, ['master']);
  assert.deepEqual(new Set(synced.updatedTags), new Set(['v1', 'v2']));
  assert.equal(git(gitee, ['rev-parse', 'refs/heads/master']), githubHead, '分叉分支被 GitHub 覆盖');
  assert.equal(git(gitee, ['rev-parse', 'refs/tags/v1^{}']), base, '指向错误提交的已有标签被纠正');
  assert.equal(git(gitee, ['rev-parse', 'refs/tags/v2^{}']), githubHead, 'GitHub 新标签已同步');
  assert.equal(git(gitee, ['rev-parse', 'refs/tags/gitee-only^{}']), giteeAhead, 'Gitee 独有标签保留');
  assert.equal(forceMirrorGithubToGitee(opts).pushed, 0, '一致时无需重复推送');
});
test('Pull 镜像 webhook 触发与默认覆盖开关', async () => {
  const calls = [];
  const ok = await triggerGiteeRemoteMirrorPull({
    api: 'https://gitee.test/api/v5', token: 'tok', repo: 'owner/repo',
    fetchImpl: async (url, init) => { calls.push({ url: String(url), method: init.method }); return new Response('', { status: 200 }); },
  });
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].url, /^https:\/\/gitee\.test\/api\/v5\/repos\/owner\/repo\/remote_mirror\/pull\?access_token=tok$/);
  assert.equal(ok.ok, true);
  await assert.rejects(
    triggerGiteeRemoteMirrorPull({ api: 'https://gitee.test/api/v5', token: 'tok', repo: 'owner/repo', fetchImpl: async () => new Response(JSON.stringify({ message: 'not found' }), { status: 404 }) }),
    /Gitee Pull 镜像触发失败，HTTP 404: not found/
  );
  const defaults = parsePublishArgs([], {});
  assert.deepEqual([defaults.forceRefs, defaults.replaceExisting, defaults.remoteMirrorPull], [true, true, false]);
  const custom = parsePublishArgs(['--no-force-refs', '--no-replace-existing', '--remote-mirror-pull'], {});
  assert.deepEqual([custom.forceRefs, custom.replaceExisting, custom.remoteMirrorPull], [false, false, true]);
});
test('GitHub 最新发行版高于目标标签时拒绝发布', async () => {
  const errors = [];
  const code = await publishMain(['--version', VERSION, '--dry-run'], {
    log: () => {}, errorLog: (line) => errors.push(line), env: {},
    fetchImpl: async (url) => new Response(JSON.stringify(String(url).endsWith('/releases/latest') ? { tag_name: 'v5.2.0.11' } : {
      draft: false, prerelease: false, body: 'notes', assets: ALL_ASSETS.map((name) => ({ name, size: 100 })),
    }), { status: 200 }),
  });
  assert.equal(code, 2);
  assert.match(errors.join('\n'), /GitHub 最新发行版是 v5\.2\.0\.11/);
});
