'use strict';
// 构建矩阵：四个产品统一区域后缀，三平台发布资产与包名/前缀同源。
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const {
  checkBuildMatrix, buildAssetNames, EXPECTED_PROFILES, EXPECTED_PACKAGE_NAMES, EXPECTED_ASSET_PREFIXES,
} = require('../check-build-matrix.js');
const profiles = require('../profiles.js');

const repoRoot = path.join(__dirname, '..', '..');

test('四个产品与 24 个三平台发布资产完全匹配且不重复', () => {
  const result = checkBuildMatrix();
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.deepEqual(result.profiles.sort(), [...EXPECTED_PROFILES].sort());
  assert.equal(result.assets.length, 12, 'Windows：4 产品 × Setup/Portable/Runtime');
  assert.equal(result.linuxAssets.length, 8);
  assert.equal(result.macAssets.length, 4);
  assert.equal(result.allAssets.length, 24);
  assert.equal(new Set(result.allAssets).size, 24);
});

test('三平台资产统一用区域后缀命名，不再产出旧名或别名副本', () => {
  const result = checkBuildMatrix({ version: '9.9.9.9' });
  assert.deepEqual(result.assets, [
    'WorkBabby-CN-Setup-9.9.9.9.exe', 'WorkBabby-CN-Portable-9.9.9.9.zip', 'WorkBabby-CN-Runtime-9.9.9.9.zip',
    'WorkBabby-AI-Setup-9.9.9.9.exe', 'WorkBabby-AI-Portable-9.9.9.9.zip', 'WorkBabby-AI-Runtime-9.9.9.9.zip',
    'CodeBabby-CN-Setup-9.9.9.9.exe', 'CodeBabby-CN-Portable-9.9.9.9.zip', 'CodeBabby-CN-Runtime-9.9.9.9.zip',
    'CodeBabby-AI-Setup-9.9.9.9.exe', 'CodeBabby-AI-Portable-9.9.9.9.zip', 'CodeBabby-AI-Runtime-9.9.9.9.zip',
  ]);
  assert.deepEqual(result.linuxAssets, [
    'WorkBabby-CN_9.9.9.9_amd64.deb', 'WorkBabby-CN_9.9.9.9_arm64.deb',
    'WorkBabby-AI_9.9.9.9_amd64.deb', 'WorkBabby-AI_9.9.9.9_arm64.deb',
    'CodeBabby-CN_9.9.9.9_amd64.deb', 'CodeBabby-CN_9.9.9.9_arm64.deb',
    'CodeBabby-AI_9.9.9.9_amd64.deb', 'CodeBabby-AI_9.9.9.9_arm64.deb',
  ]);
  assert.deepEqual(result.macAssets, [
    'workbabby-cn-9.9.9.9.dmg', 'workbabby-ai-9.9.9.9.dmg',
    'codebabby-cn-9.9.9.9.dmg', 'codebabby-ai-9.9.9.9.dmg',
  ]);
  assert.deepEqual(EXPECTED_PACKAGE_NAMES, {
    'workbuddy-cn': 'workbabby-cn',
    'workbuddy-ai': 'workbabby-ai',
    'codebuddy-cn': 'codebabby-cn',
    'codebuddy-intl': 'codebabby-ai',
  });
  assert.deepEqual(EXPECTED_ASSET_PREFIXES, {
    'workbuddy-cn': 'WorkBabby-CN',
    'workbuddy-ai': 'WorkBabby-AI',
    'codebuddy-cn': 'CodeBabby-CN',
    'codebuddy-intl': 'CodeBabby-AI',
  });
  const legacy = [
    'WorkBabby-Setup-', 'WorkBabby-Portable-', 'CodeBabby-Setup-', 'CodeBabby-Portable-',
    'workbabby-Setup-', 'workbabbyai-', 'codebabbycn-', 'codebabby-Setup-', 'codebabby-Portable-',
    'WorkBabby-Code',
  ];
  for (const prefix of legacy) {
    assert.ok(!result.allAssets.some((name) => name.startsWith(prefix)), `不应再产出历史命名: ${prefix}`);
  }
});

test('资产清单与 BUILD_PRODUCTS/packageNameFor 同源', () => {
  const products = profiles.BUILD_PRODUCTS;
  const names = buildAssetNames(products, '1.2.3');
  for (const id of EXPECTED_PROFILES) {
    assert.equal(products[id].packageName, profiles.packageNameFor(id), `${id}: 包名单一来源`);
    assert.equal(products[id].assetPrefix, profiles.assetPrefixFor(id), `${id}: 前缀单一来源`);
    assert.equal(products[id].packageName, EXPECTED_PACKAGE_NAMES[id]);
    assert.equal(products[id].assetPrefix, EXPECTED_ASSET_PREFIXES[id]);
    assert.equal(products[id].assetPrefix.toLowerCase(), products[id].packageName);
    assert.ok(names.includes(`${products[id].assetPrefix}-Setup-1.2.3.exe`), `${id}: 缺少 Setup`);
    assert.ok(names.includes(`${products[id].assetPrefix}-Portable-1.2.3.zip`), `${id}: 缺少 Portable`);
    assert.ok(names.includes(`${products[id].assetPrefix}-Runtime-1.2.3.zip`), `${id}: 缺少 Runtime`);
  }
  assert.equal(names.length, 12);
});

test('非法版本判定失败，干净检出没有 release 暂存树时不误报', () => {
  const invalid = checkBuildMatrix({ version: 'vNext' });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((error) => error.includes('版本号无效')));
  const missing = path.join(repoRoot, 'release', '.no-staged-tree-' + process.pid);
  const clean = checkBuildMatrix({ stagedScriptsDir: missing });
  assert.equal(clean.ok, true, clean.errors.join('; '));
});

test('BUILD_RUNTIME_FILES 覆盖运行时依赖，validateBuildInputs 覆盖三平台', () => {
  const files = new Set(profiles.BUILD_RUNTIME_FILES);
  for (const required of ['daemon.js', 'inject.js', 'update-service.js']) {
    assert.ok(files.has(required), `${required} 必须随包发布`);
  }
  for (const platform of ['windows', 'macos', 'linux']) {
    assert.equal(profiles.validateBuildInputs(repoRoot, platform), true, platform);
  }
  assert.throws(() => profiles.validateBuildInputs(repoRoot, 'plan9'), /未知构建平台/);
});
