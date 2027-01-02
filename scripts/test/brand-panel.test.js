'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { brandPanelSource, invalidHeaderNames, protectedTokens } = require('../brand-panel.js');

function readSource(name) {
  return fs.readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

// 回归背景（2026-12-10 实机）：打包期把 inject.js 整体做 re.sub('WorkBabby' -> brand)，
// 结果 WorkBabby AI 包里 'X-WorkBabby-Token' 变成 'X-WorkBabby AI-Token'。HTTP 头名
// 不允许空格，Chromium 抛 "Failed to execute 'fetch' on 'Window': Invalid name"，
// 面板所有接口全挂；CodeBabby 包头名漂移成 'X-CodeBabby-Token'，daemon 全部 401。

test('品牌名带空格时，协议头名必须原样保留', () => {
  const source = "headers: { 'content-type': 'application/json', 'X-WorkBabby-Token': WBS_API_TOKEN }";
  const result = brandPanelSource(source, { base: 'WorkBabbyAI', brand: 'WorkBabby AI' });
  assert.match(result.text, /'X-WorkBabby-Token'/);
  assert.doesNotMatch(result.text, /X-WorkBabby AI-Token/);
  assert.deepEqual(invalidHeaderNames(result.text), []);
});

test('响应头名 X-WorkBabby-Count 同样保留', () => {
  const source = "Number(r.headers.get('X-WorkBabby-Count') || 0)";
  const result = brandPanelSource(source, { base: 'WorkBabbyAI', brand: 'WorkBabby AI' });
  assert.match(result.text, /'X-WorkBabby-Count'/);
  assert.deepEqual(invalidHeaderNames(result.text), []);
});

test('展示文案换成品牌名，仓库关键词不被改写', () => {
  const source = "'WorkBabby 主题' + '通过 WorkBabby 启动' + 'WorkBabbyAutomationRepository'";
  const result = brandPanelSource(source, { base: 'WorkBabbyAI', brand: 'WorkBabby AI' });
  assert.match(result.text, /'WorkBabby AI 主题'/);
  assert.match(result.text, /'通过 WorkBabby AI 启动'/);
  assert.match(result.text, /'WorkBabbyAutomationRepository'/);
});

test('已经写成完整品牌名的文案不会叠加成两个品牌', () => {
  const source = "'WorkBabby AI 主题'";
  const result = brandPanelSource(source, { base: 'WorkBabbyAI', brand: 'WorkBabby AI' });
  assert.equal(result.text, "'WorkBabby AI 主题'");
});

test('面板自有的导出文件名按品牌改名（不与 daemon 约定，允许替换）', () => {
  const source = "'WorkBabby-tasks.zip'";
  const result = brandPanelSource(source, { base: 'WorkBabbyAI', brand: 'WorkBabby AI' });
  assert.equal(result.text, "'WorkBabby AI-tasks.zip'");
});

test('CodeBabby 包不引入 WorkBabby 头名漂移', () => {
  const source = "'X-WorkBabby-Token' + 'WorkBabby 主题'";
  const result = brandPanelSource(source, { base: 'CodeBabby', brand: 'CodeBabby' });
  assert.match(result.text, /'X-WorkBabby-Token'/);
  assert.doesNotMatch(result.text, /X-CodeBabby-Token/);
  assert.match(result.text, /'CodeBabby 主题'/);
});

test('替换后若出现非法头名必须抛错，而不是产出残包', () => {
  assert.deepEqual(invalidHeaderNames("'X-WorkBabby AI-Token'"), ['X-WorkBabby AI-Token']);
  assert.throws(
    () => brandPanelSource("headers: { 'X-WorkBabby Token': 1 }", { base: 'WorkBabbyAI', brand: 'WorkBabby AI' }),
    /非法 HTTP 头名/,
  );
});

test('brand 为空或默认包直接跳过', () => {
  assert.throws(() => brandPanelSource('WorkBabby', { base: 'WorkBabbyAI', brand: '  ' }), /brand 不能为空/);
  const untouched = brandPanelSource("'WorkBabby 主题'", { base: 'WorkBabby', brand: 'WorkBabby' });
  assert.equal(untouched.changed, false);
  assert.equal(untouched.text, "'WorkBabby 主题'");
});

test('真实 inject.js 品牌化后头名集合不变（回归守卫）', () => {
  const source = readSource('inject.js');
  assert.ok(source.includes("'X-WorkBabby-Token'"), 'inject.js 应使用 X-WorkBabby-Token');
  const result = brandPanelSource(source, { base: 'WorkBabbyAI', brand: 'WorkBabby AI' });
  assert.equal(result.changed, true);
  // 头名一个都不能少、一个都不能变
  for (const token of ['X-WorkBabby-Token', 'X-WorkBabby-Count']) {
    assert.ok(result.text.includes("'" + token + "'"), token + ' 应原样保留');
  }
  assert.deepEqual(invalidHeaderNames(result.text), []);
  // 展示文案确实被换掉了，否则这条守卫等于没测品牌化本身
  assert.ok(result.text.includes('WorkBabby AI 主题'), '展示文案应已品牌化');
  // 保护的协议标识应当包含两个头名 + 仓库关键词
  assert.ok(protectedTokens(source).includes('WorkBabbyAutomationRepository'));
});
