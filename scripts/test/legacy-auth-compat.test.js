'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function loadHasApiToken(token) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8');
  const start = source.indexOf('function hasApiToken(req) {');
  assert.ok(start >= 0, 'daemon.js 缺少 hasApiToken');
  const end = source.indexOf('\n}\n', start);
  assert.ok(end > start, 'hasApiToken 函数边界异常');
  const code = source.slice(start, end + 3) + '\nreturn hasApiToken;';
  return new Function('API_TOKEN', 'crypto', code)(token, crypto);
}

test('5.2.0.25 及更早的 apply-update.ps1 用旧头名 X-WorkDaddy-Token 携带同一个 .api-token 仍可鉴权', () => {
  const token = 'a'.repeat(64);
  const hasApiToken = loadHasApiToken(token);
  assert.equal(hasApiToken({ headers: { 'x-workbabby-token': token } }), true);
  assert.equal(hasApiToken({ headers: { 'x-workdaddy-token': token } }), true, '旧品牌头名兼容');
  assert.equal(hasApiToken({ headers: { 'x-workdaddy-token': 'b'.repeat(64) } }), false, '旧头名也必须携带正确令牌');
  assert.equal(hasApiToken({ headers: {} }), false);
});
