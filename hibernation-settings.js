'use strict';
// 分级休眠设置（开关）的纯函数模块（不依赖 Electron，可用普通 node
// 直接测试）。设置结构：
//   { enabled: boolean,      // 总开关：关则任何组都不休眠
//     hotGroups: number,     // 热备组数：最近使用的这么多组保持存活（1-10）
//     idleMinutes: number,   // 闲置阈值：热备之外的组闲置满这么多分钟才睡（1-120）
//     prewarm: boolean }     // 悬停预热：鼠标移到组标志上提前唤醒该组
// 策略判定在 hibernation.js（planHibernation 的 opts 覆盖），本模块
// 只管设置的默认值、归一化与校验，存盘/生效由主进程负责。

const HOT_GROUPS_MIN = 1;
const HOT_GROUPS_MAX = 10;
const IDLE_MINUTES_MIN = 1;
const IDLE_MINUTES_MAX = 120;

function defaultSettings() {
  return { enabled: true, hotGroups: 3, idleMinutes: 10, prewarm: true };
}

// 把任意输入补全/钳制成完整的设置对象：缺字段用默认值，数字取整后
// 钳到合法区间，非数字回落默认值，布尔按真值取。存盘读回与 IPC
// 入参都先过这一道，保证主进程手里的设置永远完整合法。
function normalizeSettings(s) {
  const d = defaultSettings();
  if (!s || typeof s !== 'object') return d;
  return {
    enabled: s.enabled === undefined ? d.enabled : !!s.enabled,
    hotGroups: clampInt(s.hotGroups, HOT_GROUPS_MIN, HOT_GROUPS_MAX, d.hotGroups),
    idleMinutes: clampInt(s.idleMinutes, IDLE_MINUTES_MIN, IDLE_MINUTES_MAX, d.idleMinutes),
    prewarm: s.prewarm === undefined ? d.prewarm : !!s.prewarm,
  };
}

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// 保存前校验：字段给了值就必须是合法整数且在区间内，否则返回中文
// 错误字符串；没给的字段不算错（normalize 会补默认值）。合法返回 null。
function validateSettings(s) {
  if (!s || typeof s !== 'object') return '配置无效';
  if (s.hotGroups !== undefined && s.hotGroups !== null && s.hotGroups !== '') {
    const n = Number(s.hotGroups);
    if (!Number.isInteger(n) || n < HOT_GROUPS_MIN || n > HOT_GROUPS_MAX) {
      return `热备组数必须是 ${HOT_GROUPS_MIN}-${HOT_GROUPS_MAX} 的整数`;
    }
  }
  if (s.idleMinutes !== undefined && s.idleMinutes !== null && s.idleMinutes !== '') {
    const n = Number(s.idleMinutes);
    if (!Number.isInteger(n) || n < IDLE_MINUTES_MIN || n > IDLE_MINUTES_MAX) {
      return `闲置分钟数必须是 ${IDLE_MINUTES_MIN}-${IDLE_MINUTES_MAX} 的整数`;
    }
  }
  return null;
}

module.exports = { defaultSettings, normalizeSettings, validateSettings };
