'use strict';
// 关闭标签后同组内选下一个激活标签（纯函数，可单测）。
// tabsAfter：已移除被关标签后的同组标签数组；indexInGroup：被关标签原下标。
// 优先取原位置的下一个（右侧相邻），关的是组内最后一个则取新的最后一个（左侧相邻）。
// 同组已空返回 null，由调用方按既有规则处理（组归档后切到相邻组）。
function pickSameGroupTabId(tabsAfter, indexInGroup) {
  if (!Array.isArray(tabsAfter) || tabsAfter.length === 0) return null;
  const idx = Math.min(Math.max(indexInGroup, 0), tabsAfter.length - 1);
  return tabsAfter[idx].id;
}

module.exports = { pickSameGroupTabId };
