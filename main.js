'use strict';
/**
 * multibrowser — 主进程
 *
 * 标签页组模型：标签页按组组织，每个组对应一个独立的 Chromium
 * 会话分区（partition: "persist:group-<uuid>"）。同一组内的标签
 * 共享 cookie、localStorage、登录态（相当于普通浏览器的多个标签）；
 * 组与组之间完全隔离（相当于多个互不认识的浏览器）。分区数据
 * 持久化到磁盘，重启应用后登录状态仍然保留。
 *
 * 规则：
 *   - 最多 10 个组；新建组默认带 1 个空白标签页
 *   - 组内新开的页面（普通链接新标签、Ctrl+T）在同组内开新标签；
 *     带窗口特征的 window.open 弹窗则放行成独立小窗口，共享该组会话
 *   - 关闭组的最后一个标签时该组随之关闭；关掉最后一个组时
 *     自动新建一个带空白标签的组
 *   - 关闭组（×/右键）是可恢复的、不需确认：组记录整条进
 *     「已关闭的组」名单，分区数据（登录态）原样保留，之后可
 *     重新打开、改名或彻底删除；只有彻底删除才清除分区数据
 *   - 逐个关标签把组关空也进名单（带最后一个标签，1.1.8）
 *
 * 架构：
 *   主窗口
 *    ├─ 标签栏视图（顶部，本地 HTML，负责 UI）
 *    └─ 内容视图 × N（每个标签一个，同一时刻只显示激活的那个）
 */

const { app, BrowserWindow, BrowserView, WebContentsView, ipcMain, Menu, session, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { defaultSettings, validateProxySettings, buildProxyConfig, proxyLabel } = require('./proxy-config');
const { createWindowOpenHandler } = require('./popup-handler');
const { buildPageMenuItems, buildTabMenuItems, buildGroupMenuItems } = require('./context-menu');
const { applyGroupOrder, sameOrder } = require('./group-order');
const { toClosedEntry, archiveClosed, findClosed, removeClosed, renameClosed } = require('./closed-groups');

const MAX_GROUPS = 10;
const GROUP_MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
// 组颜色与组序号一一对应：① 蓝、② 绿、③ 琥珀、④ 紫、⑤ 粉、
// ⑥ 橙、⑦ 青绿、⑧ 红、⑨ 青蓝、⑩ 葡萄紫。前 5 个与 1.1.3 完全相同，
// 这样 1.1.3 的旧组在新版里标记和颜色都不变。
// 颜色跟随序号（与 ①② 标志一致），组关闭后其余组序号前移、颜色随之对应。
const GROUP_COLORS = ['#4dabf7', '#51cf66', '#fab005', '#9775fa', '#f783ac', '#fd7e14', '#20c997', '#f03e3e', '#1098ad', '#ae3ec9'];
const TABBAR_HEIGHT = 84; // 标签行 44（加高，给横向滚动条留位）+ 导航行 40
const NEW_TAB_URL = 'about:blank';
const SEARCH_ENGINE = 'https://duckduckgo.com/?q='; // 改这里可换默认搜索引擎

const TABS_FILE = path.join(app.getPath('userData'), 'tabs.json');
const PROXY_FILE = path.join(app.getPath('userData'), 'proxy-settings.json');

let mainWindow = null;
let tabbarView = null;
let panelExtraHeight = 0; // 「已关闭的组」面板打开时标签栏的额外高度（渲染进程上报）
let settingsWindow = null;
// groups: [{ id, partition, activeTabId, tabs: [{ id, title, url, loading, canGoBack, canGoForward, view, webContents }] }]
let groups = [];
let closedGroups = []; // 已关闭组名单（可恢复），条目结构见 closed-groups.js
let activeGroupId = null;
let activeTabId = null;
let currentProxy = defaultSettings();

/* ------------------------------------------------------------------ */
/* 代理设置：存盘、对所有组会话生效                                    */
/* ------------------------------------------------------------------ */
function loadProxySettings() {
  try {
    const raw = fs.readFileSync(PROXY_FILE, 'utf8');
    const s = JSON.parse(raw);
    if (s && ['direct', 'system', 'manual'].includes(s.mode)) {
      currentProxy = { ...defaultSettings(), ...s };
      return;
    }
  } catch (_) { /* 无存档或损坏时用默认直连 */ }
  currentProxy = defaultSettings();
}

function saveProxySettings() {
  try { fs.writeFileSync(PROXY_FILE, JSON.stringify(currentProxy, null, 2)); } catch (_) {}
}

function applyProxyToSession(sess) {
  return sess.setProxy(buildProxyConfig(currentProxy)).catch(() => {});
}

function applyProxyToAllTabs() {
  for (const g of groups) {
    for (const t of g.tabs) applyProxyToSession(t.webContents.session);
  }
}

/* ------------------------------------------------------------------ */
/* 视图兼容层：优先 WebContentsView（Electron 30+），回退 BrowserView */
/* ------------------------------------------------------------------ */
function createView(webPreferences) {
  if (WebContentsView) {
    const view = new WebContentsView({ webPreferences });
    return {
      view,
      webContents: view.webContents,
      setBounds: (b) => view.setBounds(b),
      setVisible: (v) => { if (view.setVisible) view.setVisible(v); },
      destroy: () => { try { view.webContents.close(); } catch (_) {} },
    };
  }
  const view = new BrowserView({ webPreferences });
  return {
    view,
    webContents: view.webContents,
    setBounds: (b) => view.setBounds(b),
    setVisible: (v) => { if (view.setVisible) view.setVisible(v); },
    destroy: () => { try { view.webContents.close(); } catch (_) {} },
  };
}

function addViewToWindow(wrapped) {
  if (mainWindow.contentView && mainWindow.contentView.addChildView) {
    mainWindow.contentView.addChildView(wrapped.view);
  } else {
    mainWindow.addBrowserView(wrapped.view);
  }
}

function removeViewFromWindow(wrapped) {
  if (mainWindow.contentView && mainWindow.contentView.removeChildView) {
    mainWindow.contentView.removeChildView(wrapped.view);
  } else {
    mainWindow.removeBrowserView(wrapped.view);
  }
}

/* ------------------------------------------------------------------ */
/* 组与标签查找                                                        */
/* ------------------------------------------------------------------ */
function findGroup(id) {
  return groups.find((g) => g.id === id) || null;
}

function findTab(id) {
  for (const g of groups) {
    const idx = g.tabs.findIndex((t) => t.id === id);
    if (idx !== -1) return { group: g, tab: g.tabs[idx], indexInGroup: idx };
  }
  return null;
}

function flatTabs() {
  const out = [];
  for (const g of groups) {
    for (const t of g.tabs) out.push({ group: g, tab: t });
  }
  return out;
}

function groupMark(group) {
  const idx = groups.indexOf(group);
  return GROUP_MARKS[idx] || '○';
}

function groupColor(group) {
  const idx = groups.indexOf(group);
  return GROUP_COLORS[idx] || '#868e96';
}

/* ------------------------------------------------------------------ */
/* 持久化：只保存新格式 { version: 2, groups: [...] }，不做旧格式迁移 */
/* 1.1.3 继承：本版不改 tabs.json 格式版本号、不改分区命名           */
/* persist:group-<uuid>、不改应用名/应用 ID（userData 路径不变），   */
/* 所以 1.1.3 的 tabs.json 可原样读回，旧组、旧分区、旧登录态都保留。 */
/* ------------------------------------------------------------------ */
function saveTabs() {
  try {
    const data = {
      version: 2,
      groups: groups.map((g) => ({
        id: g.id,
        partition: g.partition,
        name: g.name || '',
        activeTabId: g.activeTabId,
        tabs: g.tabs.map((t) => ({ id: t.id, url: t.url })),
      })),
      closedGroups,
    };
    fs.writeFileSync(TABS_FILE, JSON.stringify(data, null, 2));
  } catch (_) { /* 忽略保存失败 */ }
}

function loadSavedGroups() {
  try {
    const parsed = JSON.parse(fs.readFileSync(TABS_FILE, 'utf8'));
    if (!parsed || !Array.isArray(parsed.groups)) return [];
    const out = [];
    for (const g of parsed.groups.slice(0, MAX_GROUPS)) {
      if (!g || typeof g.partition !== 'string') continue;
      const tabs = (Array.isArray(g.tabs) ? g.tabs : [])
        .filter((t) => t && typeof t.url === 'string' && t.url.length > 0)
        .map((t) => ({ id: typeof t.id === 'string' ? t.id : crypto.randomUUID(), url: t.url }));
      if (tabs.length === 0) continue;
      const activeTabId = tabs.some((t) => t.id === g.activeTabId) ? g.activeTabId : tabs[0].id;
      out.push({
        id: typeof g.id === 'string' ? g.id : crypto.randomUUID(),
        partition: g.partition,
        name: typeof g.name === 'string' ? g.name : '',
        activeTabId, tabs,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// 已关闭组名单与活着的组同存 tabs.json（closedGroups 字段，旧存档
// 没有该字段时按空名单读入）。条目校验口径与组一致：没有分区字符串
// 的条目丢弃，没有网址的标签丢弃。
function loadSavedClosedGroups() {
  try {
    const parsed = JSON.parse(fs.readFileSync(TABS_FILE, 'utf8'));
    if (!parsed || !Array.isArray(parsed.closedGroups)) return [];
    const out = [];
    for (const e of parsed.closedGroups) {
      if (!e || typeof e.id !== 'string' || typeof e.partition !== 'string') continue;
      const tabs = (Array.isArray(e.tabs) ? e.tabs : [])
        .filter((t) => t && typeof t.url === 'string' && t.url.length > 0)
        .map((t) => ({
          id: typeof t.id === 'string' ? t.id : '',
          title: typeof t.title === 'string' ? t.title : '',
          url: t.url,
        }));
      out.push({
        id: e.id,
        partition: e.partition,
        name: typeof e.name === 'string' ? e.name : '',
        closedAt: typeof e.closedAt === 'number' ? e.closedAt : 0,
        tabs,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* URL 归一化：输入域名直接打开，否则走搜索引擎                        */
/* ------------------------------------------------------------------ */
function normalizeInput(input) {
  const text = (input || '').trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(text)) return 'https://' + text;
  return SEARCH_ENGINE + encodeURIComponent(text);
}

/* ------------------------------------------------------------------ */
/* 布局与状态同步                                                      */
/* ------------------------------------------------------------------ */
function layout() {
  if (!mainWindow) return;
  const [w, h] = mainWindow.getContentSize();
  const th = TABBAR_HEIGHT + panelExtraHeight;
  if (tabbarView) tabbarView.setBounds({ x: 0, y: 0, width: w, height: th });
  for (const { tab } of flatTabs()) {
    tab.view.setBounds({ x: 0, y: TABBAR_HEIGHT + panelExtraHeight, width: w, height: Math.max(0, h - th) });
  }
}

function publicState() {
  return {
    activeTabId,
    activeGroupId,
    maxGroups: MAX_GROUPS,
    proxyLabel: proxyLabel(currentProxy),
    closedGroups: closedGroups.map((e) => ({
      id: e.id,
      name: e.name || '',
      closedAt: e.closedAt,
      tabs: e.tabs.map((t) => ({ title: t.title || '新标签页', url: t.url || '' })),
    })),
    groups: groups.map((g) => ({
      id: g.id,
      label: groupMark(g),
      color: groupColor(g),
      name: g.name || '',
      activeTabId: g.activeTabId,
      tabs: g.tabs.map((t) => ({
        id: t.id,
        title: t.title || '新标签页',
        url: t.url || '',
        loading: t.loading,
        canGoBack: t.canGoBack,
        canGoForward: t.canGoForward,
      })),
    })),
  };
}

function pushState() {
  if (tabbarView) tabbarView.webContents.send('tabs:state', publicState());
  saveTabs();
}

function canGoBack(wc) {
  return wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
}
function canGoForward(wc) {
  return wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
}

function updateTabFromWebContents(tab) {
  const wc = tab.webContents;
  tab.url = wc.getURL() || tab.url;
  tab.title = wc.getTitle() || tab.title;
  tab.canGoBack = canGoBack(wc);
  tab.canGoForward = canGoForward(wc);
}

/* ------------------------------------------------------------------ */
/* 组与标签操作                                                        */
/* ------------------------------------------------------------------ */
function createTabInGroup(group, url, existingId) {
  const taken = flatTabs().some(({ tab }) => tab.id === existingId);
  const id = existingId && !taken ? existingId : crypto.randomUUID();
  // 关键：同组标签共享同一个持久化分区，组间分区不同、互不共享。
  const wrapped = createView({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    partition: group.partition,
  });
  const wc = wrapped.webContents;
  const tab = {
    id, title: '新标签页', url: url || NEW_TAB_URL, loading: false,
    canGoBack: false, canGoForward: false, view: wrapped, webContents: wc,
  };

  wc.on('page-title-updated', () => { updateTabFromWebContents(tab); pushState(); });
  wc.on('did-start-loading', () => { tab.loading = true; pushState(); });
  wc.on('did-stop-loading', () => { tab.loading = false; updateTabFromWebContents(tab); pushState(); });
  wc.on('did-navigate', () => { updateTabFromWebContents(tab); pushState(); });
  wc.on('did-navigate-in-page', () => { updateTabFromWebContents(tab); pushState(); });
  wc.on('did-fail-load', (_e, code, _desc, validatedURL) => {
    // -3 是用户主动中止（地址栏输入、切换等），不算失败
    if (code !== -3 && validatedURL && validatedURL === tab.url) { tab.loading = false; pushState(); }
  });
  wc.setWindowOpenHandler(createWindowOpenHandler({
    partition: group.partition,
    openInGroupTab: (target) => {
      const opened = createTabInGroup(group, target);
      if (opened) activateTab(opened.id);
    },
  }));
  attachPageContextMenu(wc, () => group);
  wc.on('before-input-event', (_event, input) => {
    if (!input.control && !input.meta) return;
    const key = input.key.toLowerCase();
    if (key === 't') { const t = createTabInGroup(group); if (t) activateTab(t.id); }
    else if (key === 'w') { closeTab(tab.id); }
    else if (key === 'l') { if (tabbarView) tabbarView.webContents.send('tabs:focus-url'); }
    else if (key === 'tab') { cycleTab(input.shift ? -1 : 1); }
  });

  addViewToWindow(wrapped);
  group.tabs.push(tab);
  // 先套用代理、再生效后再加载页面，避免首个请求抢在代理生效前发出。
  applyProxyToSession(wc.session).then(() => wc.loadURL(tab.url).catch(() => {}));
  return tab;
}

function createGroup() {
  if (groups.length >= MAX_GROUPS) return null;
  const group = {
    id: crypto.randomUUID(),
    partition: 'persist:group-' + crypto.randomUUID(),
    name: '',
    activeTabId: null,
    tabs: [],
  };
  groups.push(group);
  const tab = createTabInGroup(group, NEW_TAB_URL);
  group.activeTabId = tab.id;
  return group;
}

function activateTab(id) {
  const found = findTab(id);
  if (!found) return;
  activeGroupId = found.group.id;
  activeTabId = id;
  found.group.activeTabId = id;
  for (const { tab } of flatTabs()) tab.view.setVisible(tab.id === id);
  layout();
  pushState();
}

function activateGroup(id) {
  const group = findGroup(id);
  if (!group) return;
  if (group.activeTabId && group.tabs.some((t) => t.id === group.activeTabId)) {
    activateTab(group.activeTabId);
  } else if (group.tabs.length > 0) {
    activateTab(group.tabs[0].id);
  }
}

function cycleTab(delta) {
  const flat = flatTabs();
  if (flat.length < 2) return;
  const idx = flat.findIndex(({ tab }) => tab.id === activeTabId);
  const next = flat[(idx + delta + flat.length) % flat.length];
  if (next) activateTab(next.tab.id);
}

function navigateTab(id, input) {
  const found = findTab(id);
  if (!found) return;
  const url = normalizeInput(input);
  if (!url) return;
  found.tab.url = url;
  found.tab.webContents.loadURL(url).catch(() => {});
  pushState();
}

function closeTab(id) {
  const found = findTab(id);
  if (!found) return;
  const { group, tab, indexInGroup } = found;
  const flatBefore = flatTabs();
  const flatIdx = flatBefore.findIndex(({ tab: t }) => t.id === id);
  group.tabs.splice(indexInGroup, 1);
  removeViewFromWindow(tab.view);
  tab.view.destroy();
  // 注意：分区数据刻意不删除——关闭标签不会注销登录，
  // 如需彻底清除，可在用户数据目录 Partitions/ 下删除对应文件夹。
  if (group.tabs.length === 0) {
    // 逐个关标签把组关空同样归档（1.1.8）：带上刚关掉的这最后一个
    // 标签进已关闭名单，之后可整组恢复（先前关掉的标签不追溯）。
    const entry = toClosedEntry(
      { id: group.id, partition: group.partition, name: group.name || '', tabs: [tab] },
      Date.now());
    if (entry) closedGroups = archiveClosed(closedGroups, entry);
    groups.splice(groups.indexOf(group), 1);
  } else if (group.activeTabId === id) {
    group.activeTabId = group.tabs[0].id;
  }
  if (groups.length === 0) {
    const g = createGroup();
    if (g) activateTab(g.tabs[0].id);
    return;
  }
  if (activeTabId === id) {
    const flatAfter = flatTabs();
    const next = flatAfter[Math.min(flatIdx, flatAfter.length - 1)];
    if (next) activateTab(next.tab.id);
  } else {
    pushState();
  }
}

function closeGroup(id) {
  const idx = groups.findIndex((g) => g.id === id);
  if (idx === -1) return;
  const [group] = groups.splice(idx, 1);
  // 关组可恢复（1.1.7）：先把整条组记录归档进已关闭名单再拆视图。
  // 分区数据不动，登录状态随分区保留，重新打开时整组回来。
  const entry = toClosedEntry(group, Date.now());
  if (entry) closedGroups = archiveClosed(closedGroups, entry);
  for (const t of group.tabs) {
    removeViewFromWindow(t.view);
    t.view.destroy();
  }
  if (groups.length === 0) {
    const g = createGroup();
    if (g) activateTab(g.tabs[0].id);
    return;
  }
  if (activeGroupId === id) {
    const next = groups[Math.min(idx, groups.length - 1)];
    activateGroup(next.id);
  } else {
    pushState();
  }
}

/* ------------------------------------------------------------------ */
/* 右键菜单（1.1.5 新增）：Electron 默认没有网页右键菜单，必须应用    */
/* 自己监听 context-menu 事件拼菜单。菜单结构走 context-menu.js 的    */
/* 纯函数（可单测），这里只负责把动作名映射回真实操作。               */
/* ------------------------------------------------------------------ */
// 在指定组里开新标签并激活（右键「在同组新标签中打开」等共用）。
function openTabInGroup(group, url) {
  if (!group) return null;
  const t = createTabInGroup(group, url);
  if (t) activateTab(t.id);
  return t;
}

// 弹窗窗口（真实 BrowserWindow）没有现成的组对象，按分区反查它属于哪组。
function groupForWebContents(wc) {
  const part = wc.session && wc.session.partition;
  if (!part) return null;
  return groups.find((g) => g.partition === part) || null;
}

// 把 context-menu.js 返回的描述数组映射为菜单模板并弹出。
// handlers: { [action]: (params) => void }
function popupMenu(items, handlers, params) {
  const template = items.map((d) => {
    if (d.kind === 'separator') return { type: 'separator' };
    return {
      label: d.label,
      enabled: d.enabled !== false,
      click: () => { const h = handlers[d.action]; if (h) h(params); },
    };
  });
  if (template.length === 0) return;
  Menu.buildFromTemplate(template).popup({ window: mainWindow || undefined });
}

// 给一个网页内容装上右键菜单。getGroup 是惰性求值：标签的组在创建时
// 已定；弹窗则在每次右键时按分区反查。opts 透传给菜单构建器。
// 同一个 webContents 只挂一次：标签视图既在创建时显式挂、又会被
// web-contents-created 全局钩子扫到，靠这个集合防重复弹两次菜单。
const contextMenuAttached = new WeakSet();
function attachPageContextMenu(wc, getGroup, opts) {
  if (contextMenuAttached.has(wc)) return;
  contextMenuAttached.add(wc);
  wc.on('context-menu', (_e, params) => {
    const group = typeof getGroup === 'function' ? getGroup() : null;
    const items = buildPageMenuItems(params, {
      canGoBack: canGoBack(wc),
      canGoForward: canGoForward(wc),
    }, opts);
    popupMenu(items, {
      'open-link-in-group-tab': (p) => {
        if (!openTabInGroup(group, p.linkURL) && p.linkURL) wc.loadURL(p.linkURL).catch(() => {});
      },
      'copy-link': (p) => clipboard.writeText(p.linkURL || ''),
      'copy-image': (p) => wc.copyImageAt(p.x, p.y),
      'save-image': (p) => { if (p.srcURL) wc.downloadURL(p.srcURL); },
      'copy-selection': (p) => clipboard.writeText(p.selectionText || ''),
      'search-selection': (p) => {
        const q = (p.selectionText || '').trim();
        if (!q) return;
        const url = SEARCH_ENGINE + encodeURIComponent(q);
        if (!openTabInGroup(group, url)) wc.loadURL(url).catch(() => {});
      },
      'cut': () => wc.cut(),
      'copy': () => wc.copy(),
      'paste': () => wc.paste(),
      'select-all': () => wc.selectAll(),
      'undo': () => wc.undo(),
      'redo': () => wc.redo(),
      'back': () => { if (canGoBack(wc)) wc.goBack(); },
      'forward': () => { if (canGoForward(wc)) wc.goForward(); },
      'reload': () => wc.reload(),
      'inspect': (p) => wc.inspectElement(p.x, p.y),
    }, params);
  });
}

// 标签右键菜单（由标签栏渲染进程经 IPC 触发，主进程拼菜单弹出）。
function showTabContextMenu(tabId) {
  const found = findTab(tabId);
  if (!found) return;
  const { group, tab, indexInGroup } = found;
  const items = buildTabMenuItems({
    url: tab.url,
    indexInGroup,
    tabCountInGroup: group.tabs.length,
  });
  popupMenu(items, {
    'close-tab': () => closeTab(tabId),
    'close-other-tabs': () => {
      for (const t of [...group.tabs]) if (t.id !== tabId) closeTab(t.id);
    },
    'close-tabs-to-right': () => {
      const idx = group.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return;
      for (const t of group.tabs.slice(idx + 1)) closeTab(t.id);
    },
    'copy-url': () => clipboard.writeText(tab.url || ''),
  }, null);
}

// 组标志右键菜单（由标签栏渲染进程经 IPC 触发）。
function showGroupContextMenu(groupId) {
  const group = findGroup(groupId);
  if (!group) return;
  const items = buildGroupMenuItems({ canCloseGroup: true });
  popupMenu(items, {
    'new-tab-in-group': () => openTabInGroup(group),
    // 改名在标签栏里就地编辑：主进程只发通知，输入框由渲染进程负责。
    'rename-group': () => {
      if (tabbarView) tabbarView.webContents.send('tabs:edit-group-name', groupId);
    },
    'close-group': () => closeGroup(groupId),
  }, null);
}

/* ------------------------------------------------------------------ */
/* 组改名（1.1.5 新增）：组可有一个自定义名字，显示在组标志右侧，    */
/* 随 tabs.json 持久化（version 仍为 2，name 是可选字段，旧存档       */
/* 没有它时按空名读入；清空名字即恢复只显示序号标志）。               */
/* ------------------------------------------------------------------ */
const GROUP_NAME_MAX = 24; // 显示宽度有限，过长截断
function normalizeGroupName(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_MAX);
}

function renameGroup(id, name) {
  const group = findGroup(id);
  if (!group) return;
  group.name = normalizeGroupName(name);
  pushState();
}

/* ------------------------------------------------------------------ */
/* 已关闭的组（1.1.7 新增；取代 1.1.6 的关组二次确认）：关组可恢复   */
/* 后不再需要确认，关掉直接进名单；名单里每个组可重新打开、改名、   */
/* 彻底删除。只有彻底删除不可逆，所以确认只留给它。                 */
/* ------------------------------------------------------------------ */
function reopenClosedGroup(id) {
  const entry = findClosed(closedGroups, id);
  if (!entry) return { ok: false, reason: 'missing' };
  if (groups.length >= MAX_GROUPS) return { ok: false, reason: 'full' };
  closedGroups = removeClosed(closedGroups, id);
  const group = { id: entry.id, partition: entry.partition, name: entry.name || '', activeTabId: null, tabs: [] };
  groups.push(group);
  for (const t of entry.tabs) createTabInGroup(group, t.url, t.id || undefined);
  if (group.tabs.length === 0) createTabInGroup(group, NEW_TAB_URL);
  group.activeTabId = group.tabs[0] ? group.tabs[0].id : null;
  if (group.activeTabId) activateTab(group.activeTabId);
  else pushState();
  return { ok: true };
}

function renameClosedGroup(id, name) {
  if (!findClosed(closedGroups, id)) return;
  closedGroups = renameClosed(closedGroups, id, normalizeGroupName(name));
  pushState();
}

async function deleteClosedGroup(id) {
  const entry = findClosed(closedGroups, id);
  if (!entry || !mainWindow) return false;
  const label = entry.name || '未命名组';
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: '彻底删除组',
    message: `确定彻底删除组「${label}」吗？`,
    detail: `该组的 ${entry.tabs.length} 个标签记录和全部会话数据（登录状态）将被清除，无法恢复。`,
    buttons: ['彻底删除', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return false;
  closedGroups = removeClosed(closedGroups, id);
  try {
    const sess = session.fromPartition(entry.partition);
    await sess.clearStorageData();
    await sess.clearCache();
  } catch (_) { /* 清理失败不阻塞移除记录 */ }
  // 兜底删分区目录：clearStorageData 后仍可能残留空壳与缓存文件。
  try {
    const dir = path.join(app.getPath('userData'), 'Partitions', entry.partition.replace(/^persist:/, ''));
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch (_) {}
  pushState();
  return true;
}

/* ------------------------------------------------------------------ */
/* 组拖动换位（1.1.6 新增）：渲染进程发来新的组 id 全序，校验后套用  */
/* 并存盘。序号与颜色按位置派生，换位后自动按新位置重排；组名、      */
/* 分区、标签都跟着组对象走，不受影响。                               */
/* ------------------------------------------------------------------ */
function reorderGroups(orderedIds) {
  const next = applyGroupOrder(groups, orderedIds);
  if (!next) return false;
  if (sameOrder(groups, next)) return true;
  groups = next;
  pushState();
  return true;
}

/* ------------------------------------------------------------------ */
/* 标签栏视图与 IPC                                                    */
/* ------------------------------------------------------------------ */
function createTabbar() {
  const wrapped = createView({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    partition: 'persist:tabbar',
    preload: path.join(__dirname, 'preload.js'),
  });
  tabbarView = wrapped;
  wrapped.webContents.on('before-input-event', (_event, input) => {
    if (!input.control && !input.meta) return;
    const key = input.key.toLowerCase();
    if (key === 't') {
      const g = findGroup(activeGroupId) || groups[0];
      if (g) { const t = createTabInGroup(g); if (t) activateTab(t.id); }
    }
    else if (key === 'w' && activeTabId) { closeTab(activeTabId); }
    else if (key === 'tab') { cycleTab(input.shift ? -1 : 1); }
  });
  addViewToWindow(wrapped);
  wrapped.webContents.loadFile(path.join(__dirname, 'tabbar.html'));
  wrapped.webContents.on('did-finish-load', pushState);
}

/* ------------------------------------------------------------------ */
/* 菜单与代理设置窗口                                                  */
/* ------------------------------------------------------------------ */
function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 620,
    height: 580,
    minWidth: 520,
    minHeight: 480,
    parent: mainWindow,
    modal: true,
    title: '代理设置',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'persist:settings',
      preload: path.join(__dirname, 'settings-preload.js'),
    },
  });
  settingsWindow.on('closed', () => { settingsWindow = null; });
  settingsWindow.setMenu(null);
  // 设置窗口是表单页：右键只出编辑段（剪切/复制/粘贴），不带导航与检查。
  attachPageContextMenu(settingsWindow.webContents, null, { includeNav: false, includeInspect: false });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}

function buildMenu() {
  const template = [
    {
      label: '设置',
      submenu: [
        { label: '代理设置...', accelerator: 'CmdOrCtrl+,', click: openSettingsWindow },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  loadProxySettings();
  buildMenu();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: 'multibrowser',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('resize', layout);
  // 关闭整个程序要确认（1.1.8）：点窗口 × 先弹确认框，确认后才真关。
  let quitConfirmed = false;
  mainWindow.on('close', (e) => {
    if (quitConfirmed) return;
    e.preventDefault();
    dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '关闭程序',
      message: '确定关闭 multibrowser 吗？',
      detail: `当前 ${groups.length} 个组、${flatTabs().length} 个标签页。重新打开时都会恢复（登录状态保留），已关闭的组名单也在。`,
      buttons: ['关闭程序', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }).then(({ response }) => {
      if (response === 0 && mainWindow && !mainWindow.isDestroyed()) {
        quitConfirmed = true;
        mainWindow.close();
      }
    }).catch(() => {});
  });

  createTabbar();

  // 重新建窗时先清空内存状态再从存档重建：macOS 关窗不退出程序，
  // 点 Dock 图标会再次走 createWindow，若不清空，存档里的组会被
  // 重复加进还活着的 groups 数组，组数翻倍（1.1.9 修复）。
  groups = [];
  activeGroupId = null;
  activeTabId = null;
  closedGroups = loadSavedClosedGroups();
  const saved = loadSavedGroups();
  if (saved.length > 0) {
    for (const s of saved) {
      const group = { id: s.id, partition: s.partition, name: s.name || '', activeTabId: null, tabs: [] };
      groups.push(group);
      for (const t of s.tabs) createTabInGroup(group, t.url, t.id);
      group.activeTabId = s.activeTabId && group.tabs.some((t) => t.id === s.activeTabId)
        ? s.activeTabId
        : (group.tabs[0] ? group.tabs[0].id : null);
    }
    const first = groups[0];
    if (first) activateTab(first.activeTabId || first.tabs[0].id);
  } else {
    const g = createGroup();
    if (g) activateTab(g.tabs[0].id);
  }
  layout();
}

ipcMain.on('tabs:new', () => {
  const g = findGroup(activeGroupId) || groups[0];
  if (!g) { const ng = createGroup(); if (ng) activateTab(ng.tabs[0].id); return; }
  const t = createTabInGroup(g);
  if (t) activateTab(t.id);
});
ipcMain.on('tabs:new-in-group', (_e, groupId) => {
  const g = findGroup(groupId);
  if (!g) return;
  const t = createTabInGroup(g);
  if (t) activateTab(t.id);
});
ipcMain.on('tabs:new-group', () => {
  const g = createGroup();
  if (g) activateTab(g.tabs[0].id);
});
ipcMain.on('tabs:close', (_e, id) => closeTab(id));
ipcMain.on('tabs:close-group', (_e, id) => closeGroup(id));
ipcMain.handle('tabs:reopen-closed-group', (_e, id) => reopenClosedGroup(id));
ipcMain.on('tabs:rename-closed-group', (_e, id, name) => renameClosedGroup(id, name));
ipcMain.handle('tabs:delete-closed-group', (_e, id) => deleteClosedGroup(id));
ipcMain.on('tabs:panel-height', (_e, px) => {
  const v = Math.max(0, Math.min(360, Math.round(Number(px) || 0)));
  if (v !== panelExtraHeight) { panelExtraHeight = v; layout(); }
});
ipcMain.on('tabs:reorder-groups', (_e, orderedIds) => reorderGroups(orderedIds));
ipcMain.on('tabs:activate', (_e, id) => activateTab(id));
ipcMain.on('tabs:activate-group', (_e, id) => activateGroup(id));
ipcMain.on('tabs:navigate', (_e, id, input) => navigateTab(id, input));
ipcMain.on('tabs:back', (_e, id) => { const f = findTab(id); if (f && canGoBack(f.tab.webContents)) f.tab.webContents.goBack(); });
ipcMain.on('tabs:forward', (_e, id) => { const f = findTab(id); if (f && canGoForward(f.tab.webContents)) f.tab.webContents.goForward(); });
ipcMain.on('tabs:reload', (_e, id) => { const f = findTab(id); if (f) f.tab.webContents.reload(); });
ipcMain.on('tabs:request-state', () => pushState());
ipcMain.on('tabs:tab-context-menu', (_e, id) => showTabContextMenu(id));
ipcMain.on('tabs:group-context-menu', (_e, id) => showGroupContextMenu(id));
ipcMain.on('tabs:rename-group', (_e, id, name) => renameGroup(id, name));
ipcMain.on('tabs:url-context-menu', () => {
  // 地址栏右键编辑菜单：主进程无从得知输入框的选区状态，动作一律
  // 放行，由标签栏 webContents 对当前聚焦的输入框执行（无选区时
  // 剪切/复制自然无效果，与 Chrome 的置灰表现略有差别，可接受）。
  if (!tabbarView) return;
  const wc = tabbarView.webContents;
  const items = buildPageMenuItems(
    { isEditable: true, editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true } },
    null, { includeNav: false, includeInspect: false });
  popupMenu(items, {
    'cut': () => wc.cut(),
    'copy': () => wc.copy(),
    'paste': () => wc.paste(),
    'select-all': () => wc.selectAll(),
  }, null);
});

ipcMain.handle('proxy:get', () => currentProxy);
ipcMain.handle('proxy:set', (_e, s) => {
  const error = validateProxySettings(s);
  if (error) return { ok: false, error };
  currentProxy = {
    mode: s.mode,
    type: s.type === 'socks5' ? 'socks5' : 'http',
    host: String(s.host || '').trim(),
    port: String(s.port || '').trim(),
    bypass: String(s.bypass || ''),
  };
  saveProxySettings();
  applyProxyToAllTabs();
  pushState();
  return { ok: true };
});
ipcMain.on('proxy:close', () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
});

// 独立弹窗（window.open 放行的真实窗口）也要有右键菜单：它们与标签
// 视图不同路径创建，这里按「组分区」特征统一给新出现的网页内容挂上；
// 组在右键时按分区反查（见 groupForWebContents）。
app.on('web-contents-created', (_e, wc) => {
  const part = wc.session && wc.session.partition;
  if (part && part.startsWith('persist:group-')) {
    attachPageContextMenu(wc, () => groupForWebContents(wc));
  }
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
