'use strict';
// 代理设置窗口的安全桥。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('proxyApi', {
  get: () => ipcRenderer.invoke('proxy:get'),
  set: (settings) => ipcRenderer.invoke('proxy:set', settings),
  close: () => ipcRenderer.send('proxy:close'),
});
