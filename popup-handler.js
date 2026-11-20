'use strict';
// 新窗口打开策略（主程序与弹窗测试共用同一份代码）：
//  - disposition 为 new-window（window.open 带窗口特征、Shift+点击等）：
//    放行成真正的独立小窗口，并共享来源标签所在组的分区，
//    弹窗里的登录态与组内标签互通。
//  - 先空白后填地址的打开（window.open('', '_blank')，常见于 OAuth 连接器）：
//    也放行成独立弹窗，否则打开方拿到 null、没法再填地址，标签会死在空白页。
//  - 其他情况（普通新标签链接等）：由调用方在同组内开新标签。
const { parseWindowFeatures } = require('./window-features');

function createWindowOpenHandler({ partition, openInGroupTab }) {
  return ({ url, features, disposition }) => {
    // 弹窗（window.open 带窗口特征、Shift+点击等 new-window 场景）：
    // 放行成真正的独立小窗口，共享来源标签所在组的分区。
    if (disposition === 'new-window') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...parseWindowFeatures(features),
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            partition,
          },
        },
      };
    }
    // 先空白后填地址的打开方式（如 OAuth 连接器：先 window.open('', '_blank')
    // 占位，再由脚本把地址填进去）：拒绝会让打开方拿到 null，没法再填地址，
    // 标签会永远停在 about:blank。所以这类空白打开也放行成独立弹窗，
    // 打开方拿到真窗口引用后才能继续填地址，流程与 Chrome 里一致。
    if (!url || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...parseWindowFeatures(features),
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            partition,
          },
        },
      };
    }
    openInGroupTab(url);
    return { action: 'deny' };
  };
}

module.exports = { createWindowOpenHandler };
