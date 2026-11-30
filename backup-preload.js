'use strict';
// 导出备份选择窗口的安全桥：向主进程要组清单、提交所选组导出。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('backupApi', {
  list: () => ipcRenderer.invoke('backup:list'),
  exportSelected: (refs) => ipcRenderer.invoke('backup:export', refs),
  close: () => ipcRenderer.send('backup:close'),
});
