'use strict';
// 设置窗口的安全桥：代理设置与分级休眠设置各一份。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('proxyApi', {
  get: () => ipcRenderer.invoke('proxy:get'),
  set: (settings) => ipcRenderer.invoke('proxy:set', settings),
  close: () => ipcRenderer.send('proxy:close'),
});

contextBridge.exposeInMainWorld('hibernationApi', {
  get: () => ipcRenderer.invoke('hibernation:get'),
  set: (settings) => ipcRenderer.invoke('hibernation:set', settings),
});

// 窗口按菜单入口切换显示哪一节（代理设置 / 休眠设置）。
contextBridge.exposeInMainWorld('settingsApi', {
  onSection: (cb) => ipcRenderer.on('settings:section', (_e, s) => cb(s)),
});
