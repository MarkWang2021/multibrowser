'use strict';
/**
 * 已关闭组名单的纯函数操作（1.1.7 新增）。
 *
 * 关组不再是销毁：组记录（id、分区、组名、标签的标题与网址）整条
 * 挪进这个名单随 tabs.json 存盘，之后可以按原分区重新打开（登录
 * 状态挂在分区上，组回来登录就在）、改名，或彻底删除（连分区
 * 数据一起清）。名单按关闭时间倒序：最近关的排在最前面。
 *
 * entry: { id, partition, name, closedAt,
 *          tabs: [{ id, title, url }] }
 * 本模块不碰 Electron、不碰磁盘，主进程负责真正的建组与清数据。
 */

// 把一个活着的组快照成名单条目。group.tabs 需带 id/title/url。
function toClosedEntry(group, closedAt) {
  if (!group || typeof group.id !== 'string' || typeof group.partition !== 'string') return null;
  const tabs = (Array.isArray(group.tabs) ? group.tabs : [])
    .filter((t) => t && typeof t.url === 'string' && t.url.length > 0)
    .map((t) => ({
      id: typeof t.id === 'string' ? t.id : '',
      title: typeof t.title === 'string' ? t.title : '',
      url: t.url,
    }));
  return {
    id: group.id,
    partition: group.partition,
    name: typeof group.name === 'string' ? group.name : '',
    closedAt: typeof closedAt === 'number' ? closedAt : 0,
    tabs,
  };
}

// 新关闭的组插到名单最前面；同 id 已在名单里时先摘掉旧的，
// 保证一个组在名单里最多出现一次。
function archiveClosed(list, entry) {
  const base = Array.isArray(list) ? list : [];
  if (!entry) return base.slice();
  return [entry, ...base.filter((e) => e && e.id !== entry.id)];
}

function findClosed(list, id) {
  if (!Array.isArray(list)) return null;
  return list.find((e) => e && e.id === id) || null;
}

function removeClosed(list, id) {
  const base = Array.isArray(list) ? list : [];
  return base.filter((e) => e && e.id !== id);
}

// name 由调用方先归一化（主进程与活着的组共用同一套组名规则）。
function renameClosed(list, id, name) {
  const base = Array.isArray(list) ? list : [];
  return base.map((e) => (e && e.id === id ? { ...e, name: String(name == null ? '' : name) } : e));
}

module.exports = { toClosedEntry, archiveClosed, findClosed, removeClosed, renameClosed };
