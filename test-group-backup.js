'use strict';
// 验证组备份纯模块（纯 node 测试，不需要 Electron）：
// 用法：node test-group-backup.js
const assert = require('node:assert');
const { serializeBackup, parseBackup, planImport, originsForGroup } = require('./group-backup');

// ---- 1. 序列化/解析往返 ----
const rawGroups = [
  {
    name: '工作号',
    closed: false,
    tabs: [
      { title: 'Muse', url: 'https://muse.ai/chat' },
      { title: '', url: 'https://example.com/a' },
      { title: '无网址丢弃', url: '' },
    ],
    cookies: [
      // Electron cookies.get 的原形（带 hostOnly 等多余字段）
      {
        name: '__Host-hatch_one_tap', value: 'v1', domain: 'muse.ai', path: '/',
        secure: true, httpOnly: true, expirationDate: 1893456000.5, hostOnly: true, sameSite: 'lax',
      },
      { name: 'pref', value: 'zh', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
      { value: '无名不可用', domain: 'x.com' }, // 归一化时应被丢弃
    ],
    localStorage: {
      'https://muse.ai': { token: 'abc', theme: 'dark' },
      'https://example.com': {},
    },
  },
  {
    name: '已关掉的组',
    closed: true,
    tabs: [{ title: 'Foo', url: 'https://foo.com/app' }],
    cookies: [],
    localStorage: {},
  },
];

const backup = serializeBackup(rawGroups, 1700000000000);
assert.strictEqual(backup.app, 'multibrowser');
assert.strictEqual(backup.kind, 'group-backup');
assert.strictEqual(backup.version, 1);
assert.strictEqual(backup.exportedAt, 1700000000000);
assert.strictEqual(backup.groups.length, 2);
assert.strictEqual(backup.groups[0].tabs.length, 2, '无网址标签应被丢弃');
assert.strictEqual(backup.groups[0].cookies.length, 2, '无名 cookie 应被丢弃');
assert.strictEqual(backup.groups[0].cookies[0].expirationDate, 1893456000.5);
assert.strictEqual(backup.groups[0].cookies[0].session, false);
assert.strictEqual(backup.groups[0].cookies[1].session, true);
assert.strictEqual(backup.groups[1].closed, true);

const roundTripped = parseBackup(JSON.stringify(backup, null, 2));
assert.ok(!roundTripped.error, '往返解析不应报错：' + (roundTripped.error || ''));
assert.deepStrictEqual(roundTripped.groups, backup.groups);

// ---- 2. 坏文件报错 ----
assert.ok(parseBackup('这不是 JSON').error, '非 JSON 应报错');
assert.ok(parseBackup('').error, '空文件应报错');
assert.ok(parseBackup('{"app":"multibrowser","kind":"session-cookies","cookies":[]}').error,
  '旧的登录状态导出文件不是组备份，应报错');
assert.ok(parseBackup('{"app":"other","kind":"group-backup","groups":[]}').error, 'app 不对齐应报错');
assert.ok(parseBackup('{"app":"multibrowser","kind":"group-backup"}').error, '缺 groups 应报错');
assert.ok(parseBackup('{"app":"multibrowser","kind":"group-backup","groups":[{"tabs":[]}]}').error,
  '组没有组名应报错');
assert.ok(parseBackup('{"app":"multibrowser","kind":"group-backup","groups":[{"name":"  "}]}').error,
  '组名全空白应报错');
const emptyOk = parseBackup('{"app":"multibrowser","kind":"group-backup","groups":[]}');
assert.ok(!emptyOk.error && emptyOk.groups.length === 0, '空组列表是合法备份');

// ---- 3. 解析容错：形状不对的字段归一化，不整组报废 ----
const tolerant = parseBackup(JSON.stringify({
  app: 'multibrowser', kind: 'group-backup', version: 1,
  groups: [{
    name: '  容错组  ',
    tabs: [{ url: 'https://a.com/' }, { title: '无网址', url: 42 }, 'junk'],
    cookies: [{ name: 'a', value: 1, domain: 'a.com' }, null, { domain: 'b.com' }],
    localStorage: { 'https://a.com': { k: 7, s: 'x' }, 'bad': 'not-an-object', 'https://b.com': null },
  }],
}));
assert.ok(!tolerant.error);
assert.strictEqual(tolerant.groups[0].name, '容错组', '组名应折叠空白');
assert.deepStrictEqual(tolerant.groups[0].tabs, [{ title: '', url: 'https://a.com/' }]);
assert.strictEqual(tolerant.groups[0].cookies.length, 1);
assert.strictEqual(tolerant.groups[0].cookies[0].value, '1', 'cookie 值应转字符串');
assert.deepStrictEqual(tolerant.groups[0].localStorage, { 'https://a.com': { k: '7', s: 'x' } });

// ---- 4. planImport 三种分支 + 活组优先 ----
const plan = planImport(
  [{ name: '活组' }, { name: '关组' }, { name: '新组' }, { name: '两边都有' }],
  ['活组', '两边都有'],
  ['关组', '两边都有']
);
assert.deepStrictEqual(plan, [
  { name: '活组', action: 'merge-live' },
  { name: '关组', action: 'merge-closed' },
  { name: '新组', action: 'create' },
  { name: '两边都有', action: 'merge-live' },
]);
assert.deepStrictEqual(planImport([], [], []), []);

// ---- 5. originsForGroup 推导 ----
const origins = originsForGroup({
  tabs: [
    { url: 'https://muse.ai/chat/1' },
    { url: 'http://foo.com:8080/app' },
    { url: 'about:blank' },
    { url: 'file:///etc/hosts' },
    { url: 'https://muse.ai/other' }, // 与第一条同 origin，去重
  ],
  cookies: [
    { domain: '.example.com' },
    { domain: 'muse.ai' }, // 与标签 origin 相同，去重
    { domain: '.sub.example.com' },
    { domain: '' },
    {},
  ],
});
assert.deepStrictEqual(origins, [
  'https://muse.ai',
  'http://foo.com:8080',
  'https://example.com',
  'https://sub.example.com',
]);
assert.deepStrictEqual(originsForGroup({}), []);
assert.deepStrictEqual(originsForGroup(null), []);

console.log('GROUP BACKUP PASS');
