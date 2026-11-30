'use strict';
// 登录状态导入/导出纯函数单测：node test-session-transfer.js
const assert = require('assert');
const { parseCookiesText, serializeExport, cookieToSetDetails } = require('./session-transfer');

// 1. JSON 往返：serializeExport 拼的结构经 parseCookiesText 原样回来
const srcCookies = [
  {
    name: 'sid', value: 'abc123', domain: '.example.com', path: '/',
    secure: true, httpOnly: true, expirationDate: 1893456000, session: false, sameSite: 'lax',
  },
  {
    name: 'tmp', value: 'x', domain: 'foo.com', path: '/app',
    secure: false, httpOnly: false, session: true,
  },
];
const exported = serializeExport({ exportedAt: 1700000000000, groupName: '工作' }, srcCookies);
assert.strictEqual(exported.app, 'multibrowser');
assert.strictEqual(exported.kind, 'session-cookies');
assert.strictEqual(exported.version, 1);
assert.strictEqual(exported.exportedAt, 1700000000000);
assert.strictEqual(exported.groupName, '工作');
const back = parseCookiesText(JSON.stringify(exported));
assert.strictEqual(back.length, 2);
assert.deepStrictEqual(back[0], srcCookies[0]);
assert.deepStrictEqual(back[1], srcCookies[1]);

// 2. 纯 cookie 数组的 JSON 也认；坏条目（无名/无域名）在解析时丢掉
const arrBack = parseCookiesText(JSON.stringify([
  { name: 'a', value: '1', domain: 'a.com' },
  { value: '2', domain: 'b.com' },
  { name: 'c', value: '3' },
]));
assert.strictEqual(arrBack.length, 1);
assert.strictEqual(arrBack[0].name, 'a');
assert.strictEqual(arrBack[0].path, '/'); // 缺省路径补 /
assert.strictEqual(arrBack[0].session, true); // 无过期时间即会话 cookie

// 3. 识别不了的内容返回空数组，不抛错
assert.deepStrictEqual(parseCookiesText(''), []);
assert.deepStrictEqual(parseCookiesText('{不是JSON'), []);
assert.deepStrictEqual(parseCookiesText('{"foo":1}'), []);

// 4. Netscape 解析：普通行、#HttpOnly_ 行、注释行、坏行、会话 cookie
const netscape = [
  '# Netscape HTTP Cookie File',
  '# 这是注释行，应跳过',
  ['.example.com', 'TRUE', '/', 'TRUE', '1893456000', 'sid', 'abc123'].join('\t'),
  '#HttpOnly_' + ['.example.com', 'TRUE', '/', 'TRUE', '1893456000', 'token', 'zzz'].join('\t'),
  ['foo.com', 'FALSE', '/app', 'FALSE', '0', 'tmp', 'x'].join('\t'), // 过期 0 = 会话 cookie
  '坏行没有制表符',
  ['only', 'three', 'cols'].join('\t'), // 列数不足，跳过
].join('\n');
const nc = parseCookiesText(netscape);
assert.strictEqual(nc.length, 3);
assert.deepStrictEqual(nc[0], {
  name: 'sid', value: 'abc123', domain: '.example.com', path: '/',
  secure: true, httpOnly: false, expirationDate: 1893456000, session: false,
});
assert.strictEqual(nc[1].name, 'token');
assert.strictEqual(nc[1].httpOnly, true); // #HttpOnly_ 前缀被识别
assert.strictEqual(nc[2].name, 'tmp');
assert.strictEqual(nc[2].session, true);
assert.strictEqual(nc[2].expirationDate, undefined);

// 5. set 参数构建：url 按 secure/domain/path 拼，域名在 url 里去前导点
const d1 = cookieToSetDetails(srcCookies[0]);
assert.strictEqual(d1.url, 'https://example.com/');
assert.strictEqual(d1.domain, '.example.com'); // domain 字段原样保留
assert.strictEqual(d1.expirationDate, 1893456000); // 过期时间透传
assert.strictEqual(d1.sameSite, 'lax');
const d2 = cookieToSetDetails(srcCookies[1]);
assert.strictEqual(d2.url, 'http://foo.com/app'); // 非 secure 用 http
assert.strictEqual('expirationDate' in d2, false); // 会话 cookie 不带过期时间
assert.strictEqual(cookieToSetDetails({ value: 'x', domain: 'a.com' }), null); // 无名不可用
assert.strictEqual(cookieToSetDetails(null), null);

// 6. host-only 与 __Host- 前缀：不带前导点的域名是主机专属 cookie，
//    set 参数里不能带 domain（带了 __Host- 会被 Chromium 直接拒）。
const d3 = cookieToSetDetails({ name: '__Host-hatch_one_tap', value: 'v', domain: 'muse.ai', path: '/', secure: true, httpOnly: true });
assert.strictEqual(d3.url, 'https://muse.ai/');
assert.strictEqual('domain' in d3, false);
const d4 = cookieToSetDetails({ name: 'plain', value: 'v', domain: 'foo.com', path: '/', secure: false, httpOnly: false });
assert.strictEqual('domain' in d4, false); // 普通 host-only 同理，不带 domain

console.log('SESSION TRANSFER PASS');
