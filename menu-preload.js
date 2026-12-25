'use strict';
// 独立菜单窗口的安全桥（1.4.10）：只暴露菜单渲染与点选回传。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('menuApi', {
  onShow: (cb) => ipcRenderer.on('menu:show', (_e, data) => cb(data)),
  reportSize: (w, h) => ipcRenderer.send('menu:size', w, h),
  pick: (action) => ipcRenderer.send('menu:pick', action),
  close: () => ipcRenderer.send('menu:close'),
});
