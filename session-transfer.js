'use strict';
/**
 * 登录状态（Cookie）导入/导出的纯函数模块（1.2.0 新增；不依赖
 * Electron，可用普通 node 直接测试）。
 *
 * 范围：只导 Cookie，不含 localStorage / IndexedDB——多数站点的
 * 登录态靠 Cookie 即可恢复，但个别站点还会校验本地存储，导入
 * 后仍可能需要重新登录。
 *
 * parseCookiesText 自动识别两种文本格式：
 *   1. JSON：本应用导出的结构
 *      { app:'multibrowser', kind:'session-cookies', version,
 *        exportedAt, groupName, cookies:[...] }，
 *      也接受直接就是 cookie 对象数组的 JSON。
 *   2. Netscape cookies.txt：制表符分隔 7 列（域名、子域标志、
 *      路径、secure、过期秒数、名、值）；#HttpOnly_ 前缀行是
 *      httpOnly cookie，其余以 # 开头的是注释行，跳过；列数
 *      不足的坏行跳过。过期时间为 0 的是会话 cookie。
 *
 * 统一 cookie 对象（与 Electron cookies.get 的返回同形）：
 *   { name, value, domain, path, secure, httpOnly,
 *     expirationDate（秒，持久 cookie 才有）, session（bool）,
 *     sameSite（可缺） }
 */

// 把任意来源的 cookie 条目归一化成统一形状；名或域名缺失的
// 条目不可用，返回 null（调用方据此计数跳过）。
function normalizeCookie(c) {
  if (!c || typeof c.name !== 'string' || c.name.length === 0) return null;
  if (typeof c.domain !== 'string' || c.domain.length === 0) return null;
  const out = {
    name: c.name,
    value: typeof c.value === 'string' ? c.value : String(c.value == null ? '' : c.value),
    domain: c.domain,
    path: typeof c.path === 'string' && c.path ? c.path : '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  if (typeof c.expirationDate === 'number' && c.expirationDate > 0) {
    out.expirationDate = c.expirationDate;
    out.session = false;
  } else {
    out.session = true; // 没有过期时间即会话 cookie
  }
  if (typeof c.sameSite === 'string' && c.sameSite) out.sameSite = c.sameSite;
  return out;
}

// 拼导出文件的结构（主进程负责 JSON.stringify 并写盘）。
function serializeExport(meta, cookies) {
  const m = meta || {};
  return {
    app: 'multibrowser',
    kind: 'session-cookies',
    version: 1,
    exportedAt: typeof m.exportedAt === 'number' ? m.exportedAt : Date.now(),
    groupName: typeof m.groupName === 'string' ? m.groupName : '',
    cookies: (Array.isArray(cookies) ? cookies : []).map(normalizeCookie).filter(Boolean),
  };
}

function parseNetscape(text) {
  const out = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    let line = rawLine;
    if (!line.trim()) continue;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue; // 注释行
    }
    const parts = line.split('\t');
    if (parts.length < 7) continue; // 坏行跳过
    const domain = parts[0];
    const path = parts[2];
    const secure = String(parts[3]).toUpperCase() === 'TRUE';
    const expires = Number(parts[4]);
    const name = parts[5];
    const value = parts.slice(6).join('\t'); // 值里一般没有制表符，多列时并回去
    if (!domain || !name) continue;
    const cookie = { name, value, domain, path: path || '/', secure, httpOnly };
    if (Number.isFinite(expires) && expires > 0) {
      cookie.expirationDate = expires;
      cookie.session = false;
    } else {
      cookie.session = true;
    }
    out.push(cookie);
  }
  return out;
}

// 自动识别 JSON / Netscape 并解析成统一 cookie 数组；
// 识别不了或一条都解析不出时返回空数组。
function parseCookiesText(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, ''); // 去掉可能的 BOM
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch (_) { return []; }
    const arr = Array.isArray(parsed) ? parsed
      : (parsed && Array.isArray(parsed.cookies) ? parsed.cookies : null);
    if (!arr) return [];
    return arr.map(normalizeCookie).filter(Boolean);
  }
  return parseNetscape(raw);
}

// 把统一 cookie 对象拼成 Electron session.cookies.set 的参数：
// url 由 secure/domain/path 拼（域名去掉前导点）；expirationDate
// 只在持久 cookie 时透传，会话 cookie 不带它、照常 set。
function cookieToSetDetails(cookie) {
  const c = normalizeCookie(cookie);
  if (!c) return null;
  const host = c.domain.replace(/^\.+/, '');
  if (!host) return null;
  const details = {
    url: (c.secure ? 'https://' : 'http://') + host + (c.path.startsWith('/') ? c.path : '/' + c.path),
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
  };
  // 只有带前导点的才是域名 cookie，写入时才带 domain；不带点的是
  // 主机专属（host-only）cookie，带上 domain 会被当成域名 cookie，
  // __Host- 前缀的更会被 Chromium 直接拒绝（muse.ai 的
  // __Host-hatch_one_tap 导入失败实测就是这个原因）。
  if (c.domain.startsWith('.')) details.domain = c.domain;
  if (typeof c.expirationDate === 'number') details.expirationDate = c.expirationDate;
  if (typeof c.sameSite === 'string' && c.sameSite) details.sameSite = c.sameSite;
  return details;
}

module.exports = { parseCookiesText, serializeExport, cookieToSetDetails, normalizeCookie };
