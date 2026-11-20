'use strict';
// 解析 window.open 的 features 字符串（如 "width=800,height=600,left=100,top=100"），
// 只取窗口位置尺寸，非法或越界的值丢弃。纯函数，可用 node 直接测试。
function parseWindowFeatures(features) {
  const out = {};
  if (!features || typeof features !== 'string') return out;
  const num = (v, min, max) => {
    const n = parseInt(String(v).trim(), 10);
    if (!Number.isFinite(n)) return undefined;
    return Math.min(max, Math.max(min, n));
  };
  for (const part of features.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (key === 'width') out.width = num(value, 200, 1920);
    else if (key === 'height') out.height = num(value, 200, 1200);
    else if (key === 'left') out.x = num(value, 0, 3840);
    else if (key === 'top') out.y = num(value, 0, 2160);
  }
  // 只保留解析成功的项
  for (const k of Object.keys(out)) {
    if (out[k] === undefined) delete out[k];
  }
  return out;
}

module.exports = { parseWindowFeatures };
