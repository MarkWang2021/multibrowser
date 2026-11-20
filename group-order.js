'use strict';
// 组顺序的纯函数模块（不依赖 Electron，可用普通 node 直接测试）。
// 拖动换位后，渲染进程把「新的组 id 全序」发给主进程；主进程用这里
// 校验并套用：必须是同一批组的恰好一次重排（不多、不少、不重复），
// 否则返回 null 表示拒绝（保持原顺序）。

function applyGroupOrder(groups, orderedIds) {
  if (!Array.isArray(groups) || !Array.isArray(orderedIds)) return null;
  if (orderedIds.length !== groups.length) return null;
  const byId = new Map(groups.map((g) => [g.id, g]));
  if (byId.size !== groups.length) return null;
  const seen = new Set();
  const out = [];
  for (const id of orderedIds) {
    if (!byId.has(id) || seen.has(id)) return null;
    seen.add(id);
    out.push(byId.get(id));
  }
  return out;
}

// 判断两个顺序是否相同（拖动结束但其实没换位时，主进程可跳过存盘）。
function sameOrder(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((g, i) => g.id === b[i].id);
}

module.exports = { applyGroupOrder, sameOrder };
