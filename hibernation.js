'use strict';
/**
 * 分级休眠策略的纯函数模块（1.2.0 新增；不依赖 Electron，
 * 可用普通 node 直接测试）。
 *
 * 背景：每个标签都活着一个 Chromium 视图，组开多了内存叠加。
 * 策略是分级：最近使用的 HOT_GROUPS 个组保持全部标签视图存活
 * （热备，切换零等待）；不在热备内、且闲置达到 IDLE_MS 的组
 * 才休眠——主进程销毁其全部标签视图，只留标签记录与分区数据。
 * 主进程每 CHECK_MS 跑一次策略检查，调用 planHibernation 决定
 * 这一轮让谁睡；本模块只做判定，销毁/重建视图由主进程执行。
 */

const HOT_GROUPS = 3; // 热备组数：最近使用的这么多组视图全活
const IDLE_MS = 10 * 60 * 1000; // 闲置阈值：热备之外的组闲置满这么久才睡
const CHECK_MS = 30 * 1000; // 主进程跑策略检查的间隔

// metas: [{ id, lastUsedAt, isActive, hibernated }]
// 返回这一轮应休眠的组 id 数组（保持入参顺序）。
// 热备集合：按 lastUsedAt 降序取前 hotGroups 个；活跃组必在其中
// （活跃组的 lastUsedAt 理应最新，这里再兜底一道，绝不能睡）。
// 已休眠的跳过；不在热备内且闲置 >= idleMs 才入选。
// opts 可覆盖 { hotGroups, idleMs }，缺省用上面的常量。
function planHibernation(metas, now, opts) {
  const list = (Array.isArray(metas) ? metas : [])
    .filter((m) => m && typeof m.id === 'string');
  const hotCount = opts && typeof opts.hotGroups === 'number' ? opts.hotGroups : HOT_GROUPS;
  const idleMs = opts && typeof opts.idleMs === 'number' ? opts.idleMs : IDLE_MS;
  const at = typeof now === 'number' ? now : Date.now();
  const byRecent = [...list].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  const hot = new Set(byRecent.slice(0, hotCount).map((m) => m.id));
  for (const m of list) if (m.isActive) hot.add(m.id);
  const out = [];
  for (const m of list) {
    if (m.hibernated) continue;
    if (hot.has(m.id)) continue;
    if (at - (m.lastUsedAt || 0) >= idleMs) out.push(m.id);
  }
  return out;
}

module.exports = { HOT_GROUPS, IDLE_MS, CHECK_MS, planHibernation };
