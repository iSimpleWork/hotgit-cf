import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
const calls = [];
let reply = url => Array.from({ length: Number(url.searchParams.get('per_page')) }, (_, i) => ({
  full_name: `owner/repo-${(Number(url.searchParams.get('page')) - 1) * Number(url.searchParams.get('per_page')) + i}`,
}));
const context = vm.createContext({
  URLSearchParams,
  setTimeout: callback => callback(),
  fetch: async (url, options) => {
    calls.push({ url: new URL(url), options });
    return { ok: true, json: async () => ({ items: reply(new URL(url)) }) };
  },
});
vm.runInContext(`const GITHUB_API = 'https://api.github.com'; const USER_AGENT = 'test';\n${source.slice(source.indexOf('async function githubSearch('), source.indexOf('async function githubRepo('))}`, context);
const limit = value => context.getTopRepoLimit(value === undefined ? {} : { TOP_REPO_LIMIT: value });
for (const value of [undefined, '', 'bad', '500abc', '1.5', '0', '-1', '1001']) assert.equal(limit(value), 100);
for (const value of [1, 100, 150, 500, 1000]) assert.equal(limit(String(value)), value);

for (const count of [100, 150, 500, 1000]) {
  calls.length = 0;
  const repos = await context.githubSearchTopRepos('stars:>1000', 'stars', 'test-token', count);
  assert.equal(repos.length, count);
  assert.equal(new Set(repos.map(r => r.full_name)).size, count);
  assert.equal(calls.length, Math.ceil(count / 100));
  assert.equal(repos.at(-1).full_name, `owner/repo-${count - 1}`);
  calls.forEach((call, i) => {
    assert.equal(call.url.searchParams.get('per_page'), '100');
    assert.equal(call.url.searchParams.get('page'), String(i + 1));
    assert.equal(call.options.headers.Authorization, 'token test-token');
  });
}
reply = () => [{ full_name: 'owner/only' }];
calls.length = 0;
assert.equal((await context.githubSearchTopRepos('forks:>500', 'forks', '', 500)).length, 1);
assert.equal(calls.length, 1);
reply = () => Array.from({ length: 100 }, (_, i) => ({ full_name: `owner/${i}` }));
calls.length = 0;
assert.equal((await context.githubSearchTopRepos('stars:>1000', 'stars', '', 500)).length, 100);
assert.equal(calls.length, 5);
context.fetch = async () => ({ ok: false, status: 401, text: async () => 'Bad credentials' });
await assert.rejects(context.githubSearchTopRepos('stars:>1000', 'stars', '', 500), /GitHub API 401/);
console.log('Top repo configuration and pagination checks passed');

// Exercise production crawl entrypoints with external services replaced at their boundaries.
for (const configured of [undefined, '500']) {
  const saved = [];
  const sandbox = vm.createContext({
    console: { log() {}, error() {} },
    setTimeout: callback => callback(),
    todayCST: () => '2026-12-06',
    fetchPotentialDailyRepos: async () => Array.from({ length: 300 }, (_, rank) => ({ rank: rank + 1 })),
    githubSearch: async () => Array.from({ length: 100 }, () => ({})),
    githubSearchTopRepos: async (query, sort, token, count) => Array.from({ length: count }, () => ({})),
    fmtRepo: (repo, category, rank) => ({ category, rank }),
    saveStarsHistory: async () => {},
    translateAndSaveRepos: async () => {},
    saveRepos: async (db, repos) => saved.push(repos),
    logCrawl: async () => {},
    CATEGORY_LABELS: {},
    html: value => value,
    baseLayout: () => '',
    siteUrl: () => '',
    escHtml: value => value,
  });
  vm.runInContext(source.slice(source.indexOf('function getTopRepoLimit('), source.indexOf('async function githubSearchTopRepos(')), sandbox);
  vm.runInContext(source.slice(source.indexOf('async function runCrawl('), source.indexOf('async function saveRepos(')), sandbox);
  vm.runInContext(source.slice(source.indexOf('async function pageForceUpdate('), source.indexOf('async function pageBackfillInsights(')), sandbox);
  for (const entry of ['runCrawl', 'pageForceUpdate']) {
    saved.length = 0;
    await sandbox[entry]({ DB: {}, TOP_REPO_LIMIT: configured });
    assert.deepEqual(saved.map(rows => rows.length), [entry === 'runCrawl' ? 100 : 300, 100, 100, configured ? 500 : 100, configured ? 500 : 100]);
    assert.equal(saved[3].at(-1).rank, configured ? 500 : 100);
  }
}
console.log('Scheduled and manual crawl count checks passed');
