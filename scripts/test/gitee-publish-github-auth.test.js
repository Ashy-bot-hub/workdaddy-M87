'use strict';

// 本地发布脚本访问 GitHub 接口的令牌链路：匿名每 IP 每小时 60 次，用尽后 403，
// 所以环境变量没有令牌时必须回退到本机 Git 凭据管理器并把认证头带到每个请求。
const assert = require('node:assert/strict');
const test = require('node:test');
const {
  resolveGithubToken, githubHeaders, fetchGithubRelease, main,
} = require('../gitee-publish-local.js');

test('令牌解析：环境变量优先，缺省回退本机 Git 凭据，可显式关闭', () => {
  const cred = () => 'gho_from_git_credential';
  assert.equal(resolveGithubToken({ GITHUB_TOKEN: 'ghp_env', GH_TOKEN: 'gho_other' }, { readCredential: cred }), 'ghp_env');
  assert.equal(resolveGithubToken({ GH_TOKEN: 'gho_other' }, { readCredential: cred }), 'gho_other');
  assert.equal(resolveGithubToken({}, { readCredential: cred }), 'gho_from_git_credential');
  assert.equal(resolveGithubToken({ GITEE_PUBLISH_NO_GITHUB_CREDENTIAL: '1' }, {
    readCredential: () => { throw new Error('关闭时不该读本机凭据'); },
  }), '');
  assert.equal(githubHeaders({}, 'gho_from_git_credential').Authorization, 'Bearer gho_from_git_credential');
  assert.equal(githubHeaders({}, '').Authorization, undefined);
});

test('限流 403 给出令牌提示且请求带认证头', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push(init.headers);
    return new Response(JSON.stringify({ message: 'API rate limit exceeded for 116.169.84.60.' }), {
      status: 403, headers: { 'x-ratelimit-remaining': '0' },
    });
  };
  await assert.rejects(
    fetchGithubRelease({ tag: 'v9.9.9', env: {}, githubToken: 'gho_cred', fetchImpl: fakeFetch }),
    (error) => /HTTP 403/.test(error.message) && /rate limit/.test(error.message) &&
      /GITHUB_TOKEN/.test(error.message) && /每小时只有 60 次/.test(error.message)
  );
  assert.equal(seen[0].Authorization, 'Bearer gho_cred');
});

test('入口把解析到的本机凭据令牌带到 GitHub 请求头', async () => {
  const seen = [];
  const logs = [];
  const code = await main(['--version', '9.9.9', '--dry-run'], {
    log: (line) => logs.push(line), errorLog: () => {}, env: {}, tokenFiles: [],
    readCredential: () => 'gho_from_credential',
    fetchImpl: async (url, init) => {
      seen.push(init.headers);
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    },
  });
  assert.equal(code, 2);
  assert.ok(seen.length >= 1 && seen.every((headers) => headers.Authorization === 'Bearer gho_from_credential'));
  assert.ok(logs.some((line) => line.includes('GitHub 接口已带令牌访问')));
});
