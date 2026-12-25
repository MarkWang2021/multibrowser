'use strict';
// 标签栏的安全桥：只暴露有限的标签操作，不给页面 Node 能力。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tabsApi', {
  platform: process.platform, // darwin 不显示自绘菜单栏（用系统菜单栏）
  setSidebarWidth: (px) => ipcRenderer.send('tabs:sidebar-width', px),
  menuAction: (action) => ipcRenderer.send('tabs:menu-action', action),
  openMenu: (name, rect, switchOnly) => ipcRenderer.send('tabs:open-menu', name, rect, !!switchOnly),
  onMenuState: (cb) => ipcRenderer.on('tabs:menu-state', (_e, name) => cb(name)),
  newTab: () => ipcRenderer.send('tabs:new'),
  newTabInGroup: (groupId) => ipcRenderer.send('tabs:new-in-group', groupId),
  newGroup: () => ipcRenderer.send('tabs:new-group'),
  closeTab: (id) => ipcRenderer.send('tabs:close', id),
  closeGroup: (id) => ipcRenderer.send('tabs:close-group', id),
  reopenClosedGroup: (id) => ipcRenderer.invoke('tabs:reopen-closed-group', id),
  renameClosedGroup: (id, name) => ipcRenderer.send('tabs:rename-closed-group', id, name),
  deleteClosedGroup: (id) => ipcRenderer.invoke('tabs:delete-closed-group', id),
  setPanelHeight: (px) => ipcRenderer.send('tabs:panel-height', px),
  reorderGroups: (orderedIds) => ipcRenderer.send('tabs:reorder-groups', orderedIds),
  activateTab: (id) => ipcRenderer.send('tabs:activate', id),
  activateGroup: (id) => ipcRenderer.send('tabs:activate-group', id),
  prewarmGroup: (id) => ipcRenderer.send('tabs:prewarm-group', id),
  navigate: (id, input) => ipcRenderer.send('tabs:navigate', id, input),
  back: (id) => ipcRenderer.send('tabs:back', id),
  forward: (id) => ipcRenderer.send('tabs:forward', id),
  reload: (id) => ipcRenderer.send('tabs:reload', id),
  requestState: () => ipcRenderer.send('tabs:request-state'),
  tabContextMenu: (id) => ipcRenderer.send('tabs:tab-context-menu', id),
  groupContextMenu: (id) => ipcRenderer.send('tabs:group-context-menu', id),
  renameGroup: (id, name) => ipcRenderer.send('tabs:rename-group', id, name),
  urlContextMenu: () => ipcRenderer.send('tabs:url-context-menu'),
  onEditGroupName: (cb) => ipcRenderer.on('tabs:edit-group-name', (_e, id) => cb(id)),
  onState: (cb) => ipcRenderer.on('tabs:state', (_e, state) => cb(state)),
  onFocusUrl: (cb) => ipcRenderer.on('tabs:focus-url', () => cb()),
});
