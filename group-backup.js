'use strict';
/**
 * 组备份的纯函数模块（1.3.0 新增；不依赖 Electron，可用普通
 * node 直接测试）。主进程负责对话框、session API 与隐藏窗口
 * 采集，这里只管备份文件的结构组装、解析校验、导入计划与
 * localStorage 站点（origin）推导。
 *
 * 备份文件结构（单个 JSON 可含多组）：
 *   { app: 'multibrowser', kind: 'group-backup', version: 1,
 *     exportedAt: <毫秒时间戳>,
 *     groups: [{ name, closed, tabs: [{ title, url }],
 *                cookies: [<统一 cookie 对象，见 session-transfer>],
 *                localStorage: { '<origin>': { <键>: <值> } } }] }
 *
 * 范围：组名 + 标签 + Cookie + localStorage。不含 IndexedDB /
 * Service Worker（理由同 session-transfer 的范围说明）。
 */

const { normalizeCookie } = require('./session-transfer');

// 组名清洗口径与 parse 校验共用：折叠空白、去首尾空格。
function cleanGroupName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
}

// 标签容错归一化：只留有网址的标签，标题缺省为空串。
function normalizeTabs(tabs) {
  if (!Array.isArray(tabs)) return [];
  return tabs
    .filter((t) => t && typeof t.url === 'string' && t.url.length > 0)
    .map((t) => ({ title: typeof t.title === 'string' ? t.title : '', url: t.url }));
}

// localStorage 容错归一化：{ origin: { k: v } }，键值都只留字符串
// （值不是字符串的转成字符串，origin 不是字符串的整项丢弃）。
function normalizeLocalStorage(ls) {
  const out = {};
  if (!ls || typeof ls !== 'object' || Array.isArray(ls)) return out;
  for (const [origin, entries] of Object.entries(ls)) {
    if (typeof origin !== 'string' || !origin) continue;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const clean = {};
    for (const [k, v] of Object.entries(entries)) {
      if (typeof k !== 'string') continue;
      clean[k] = typeof v === 'string' ? v : String(v == null ? '' : v);
    }
    out[origin] = clean;
  }
  return out;
}

// 把一组原始数据归一化成备份里的组条目（导出与解析共用）。
function normalizeBackupGroup(g) {
  const src = g || {};
  return {
    name: cleanGroupName(src.name),
    closed: !!src.closed,
    tabs: normalizeTabs(src.tabs),
    cookies: (Array.isArray(src.cookies) ? src.cookies : []).map(normalizeCookie).filter(Boolean),
    localStorage: normalizeLocalStorage(src.localStorage),
  };
}

// 组装备份文件结构。groupsData 是主进程逐组采集到的原始数据
// （{ name, closed, tabs, cookies（Electron 原形）, localStorage }）。
function serializeBackup(groupsData, exportedAt) {
  return {
    app: 'multibrowser',
    kind: 'group-backup',
    version: 1,
    exportedAt: typeof exportedAt === 'number' ? exportedAt : Date.now(),
    groups: (Array.isArray(groupsData) ? groupsData : []).map(normalizeBackupGroup),
  };
}

// 解析备份文件文本。成功返回 { groups: [归一化后的组] }；
// 失败返回 { error: <给用户看的原因> }。
function parseBackup(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, ''); // 去掉可能的 BOM
  let parsed;
  try { parsed = JSON.parse(raw); } catch (_) {
    return { error: '文件不是合法的 JSON，读不出备份内容。' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || parsed.app !== 'multibrowser' || parsed.kind !== 'group-backup') {
    return { error: '这个 JSON 不是本应用导出的组备份文件，可能选错了文件。本应用的备份文件名以 multibrowser-backup- 开头。' };
  }
  if (!Array.isArray(parsed.groups)) {
    return { error: '备份文件里缺少组列表（groups），文件可能已损坏。' };
  }
  const groups = [];
  for (let i = 0; i < parsed.groups.length; i++) {
    const g = normalizeBackupGroup(parsed.groups[i]);
    if (!g.name) return { error: `备份里第 ${i + 1} 组没有组名，无法导入。` };
    groups.push(g);
  }
  return { groups };
}

// 导入计划：逐组决定是并入现有组还是新建。匹配顺序按用户口径：
// 先查活着的组、再查已关闭名单（都按组名精确匹配）。
// liveNames / closedNames 是当前两边的组名数组。
function planImport(backupGroups, liveNames, closedNames) {
  const live = new Set(Array.isArray(liveNames) ? liveNames : []);
  const closed = new Set(Array.isArray(closedNames) ? closedNames : []);
  return (Array.isArray(backupGroups) ? backupGroups : []).map((g) => {
    const name = g && typeof g.name === 'string' ? g.name : '';
    if (live.has(name)) return { name, action: 'merge-live' };
    if (closed.has(name)) return { name, action: 'merge-closed' };
    return { name, action: 'create' };
  });
}

// 推导一组要采集/写回 localStorage 的站点集合：
//   标签网址的 origin（仅 http/https）
//   ∪ Cookie 域名拼出的 https://<去前导点域名>
// 去重后按出现顺序返回（标签来源在前）。
function originsForGroup(group) {
  const g = group || {};
  const seen = new Set();
  const out = [];
  const add = (origin) => {
    if (origin && !seen.has(origin)) { seen.add(origin); out.push(origin); }
  };
  for (const t of Array.isArray(g.tabs) ? g.tabs : []) {
    if (!t || typeof t.url !== 'string') continue;
    try {
      const u = new URL(t.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') add(u.origin);
    } catch (_) { /* 坏网址跳过 */ }
  }
  for (const c of Array.isArray(g.cookies) ? g.cookies : []) {
    if (!c || typeof c.domain !== 'string') continue;
    const host = c.domain.replace(/^\.+/, '');
    if (host) add('https://' + host);
  }
  return out;
}

module.exports = { serializeBackup, parseBackup, planImport, originsForGroup };
