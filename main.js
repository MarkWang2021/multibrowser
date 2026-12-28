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
 *   - 分级休眠（1.2.0）：最近使用的 3 个组热备（视图全活），其余
 *     组闲置满 10 分钟销毁全部标签视图只留记录与分区数据，激活
 *     或鼠标悬停预热时重建；策略判定见 hibernation.js
 *   - 组备份（1.3.0）：顶部菜单「备份」把整组（组名、标签、
 *     Cookie、localStorage）导出到单个 JSON，也可从备份导入；
 *     导入时同名组只并入登录信息，无同名则新建组。纯逻辑见
 *     group-backup.js
 *
 * 架构：
 *   主窗口
 *    ├─ 标签栏视图（顶部，本地 HTML，负责 UI）
 *    └─ 内容视图 × N（每个标签一个，同一时刻只显示激活的那个）
 */

const { app, BrowserWindow, BrowserView, WebContentsView, ipcMain, Menu, session, clipboard, dialog, screen } = require('electron');
const path = require('path');
// 1.4.4 改名「多分组浏览器」：先固定 userData 到旧目录 multibrowser，
// 再改应用名，避免 productName 变化导致分组/登录数据丢失。
app.setPath('userData', path.join(app.getPath('appData'), 'multibrowser'));
app.setName('多分组浏览器');
// 1.4.6 修回归：改名后默认 UA 带中文应用名「多分组浏览器/x.y.z」，
// 部分网站（如 muse.ai）拒非 ASCII UA 返回 4xx。把 UA 中应用名段
// 换回 multibrowser，确保纯 ASCII、与改名前一致；显示名不受影响。
app.userAgentFallback = app.userAgentFallback.replace(
  `${app.name}/${app.getVersion()}`,
  `multibrowser/${app.getVersion()}`
);
const fs = require('fs');
const crypto = require('crypto');
const { defaultSettings, validateProxySettings, buildProxyConfig, proxyLabel } = require('./proxy-config');
const { createWindowOpenHandler } = require('./popup-handler');
const { buildPageMenuItems, buildTabMenuItems, buildGroupMenuItems } = require('./context-menu');
const { applyGroupOrder, sameOrder } = require('./group-order');
const { pickSameGroupTabId } = require('./tab-close');
const { toClosedEntry, archiveClosed, findClosed, removeClosed, renameClosed } = require('./closed-groups');
const { planHibernation, CHECK_MS } = require('./hibernation');
const {
  defaultSettings: defaultHibernationSettings,
  normalizeSettings: normalizeHibernationSettings,
  validateSettings: validateHibernationSettings,
} = require('./hibernation-settings');
const { cookieToSetDetails } = require('./session-transfer');
const { serializeBackup, parseBackup, planImport, originsForGroup } = require('./group-backup');

const MAX_GROUPS = 10;
const GROUP_MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
// 组颜色与组序号一一对应：① 蓝、② 绿、③ 琥珀、④ 紫、⑤ 粉、
// ⑥ 橙、⑦ 青绿、⑧ 红、⑨ 青蓝、⑩ 葡萄紫。前 5 个与 1.1.3 完全相同，
// 这样 1.1.3 的旧组在新版里标记和颜色都不变。
// 颜色跟随序号（与 ①② 标志一致），组关闭后其余组序号前移、颜色随之对应。
const GROUP_COLORS = ['#4dabf7', '#51cf66', '#fab005', '#9775fa', '#f783ac', '#fd7e14', '#20c997', '#f03e3e', '#1098ad', '#ae3ec9'];
// 顶部高度（1.4.1 加高）：菜单行 38（仅 Windows/Linux 自绘菜单栏，
// macOS 用系统菜单栏不占窗口）+ 标签行 52 + 导航行 48。
const MENUBAR_HEIGHT = process.platform === 'darwin' ? 0 : 38;
const TABBAR_HEIGHT = MENUBAR_HEIGHT + 52 + 48;
const SIDEBAR_MIN = 110; // 左侧组列可拖宽范围（1.4.1）
const SIDEBAR_MAX = 320;
const SIDEBAR_DEFAULT = 152;
const NEW_TAB_URL = 'about:blank';
const SEARCH_ENGINE = 'https://www.bing.com/search?q='; // 改这里可换默认搜索引擎

const TABS_FILE = path.join(app.getPath('userData'), 'tabs.json');
const PROXY_FILE = path.join(app.getPath('userData'), 'proxy-settings.json');
const HIBERNATION_FILE = path.join(app.getPath('userData'), 'hibernation-settings.json');
const UI_FILE = path.join(app.getPath('userData'), 'ui-settings.json');

let mainWindow = null;
let tabbarView = null;
let panelExtraHeight = 0; // 「已关闭的组」面板打开时标签栏的额外高度（渲染进程上报）
let menuWindow = null; // 独立原生菜单窗口（1.4.10）：frameless 子窗口，盖在网页视图之上，菜单打开时网页不再空白
let openMenuName = null; // 当前打开的菜单名（设置/备份/编辑），null=未打开
let menuAnchor = null; // 菜单按钮在主窗口内容区的矩形（DIP），定位用
let menuBlurClosed = null; // { name, at } 失焦关闭记录：点同一按钮关菜单时 blur 先于 click，防 click 又把菜单打开
let settingsWindow = null;
// groups: [{ id, partition, name, lastUsedAt, hibernated, activeTabId,
//            tabs: [{ id, title, url, loading, canGoBack, canGoForward, loaded, view, webContents }] }]
// 休眠组的标签 view/webContents 为 null（记录与分区数据保留），唤醒时重建。
let groups = [];
let closedGroups = []; // 已关闭组名单（可恢复），条目结构见 closed-groups.js
let activeGroupId = null;
let activeTabId = null;
let currentProxy = defaultSettings();
let currentHibernation = defaultHibernationSettings();
let sidebarWidth = SIDEBAR_DEFAULT; // 左侧组列宽，可拖动调整并持久化（1.4.1）
// 界面字体/间距（1.4.2）：菜单栏/左侧栏/Tab 页各自字体+字号，左栏组行间距。
// 默认字号四处统一 12（1.4.3 用户定：菜单/组名/标签/地址栏均为 12，
// 地址栏与标签同字号、不再 +1 派生）；family 空串 = 系统默认字体栈。
const UI_DEFAULTS = {
  fonts: {
    menu: { family: '', size: 12 },
    sidebar: { family: '', size: 12 },
    tab: { family: '', size: 12 },
  },
  sidebarGap: 4, // 组行间距 px（1.4.1 现值 gap:4）
};
let uiSettings = JSON.parse(JSON.stringify(UI_DEFAULTS));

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

/* ------------------------------------------------------------------ */
/* 分级休眠设置：存盘、策略与预热都读这一份（开关见设置窗口）         */
/* ------------------------------------------------------------------ */
function loadHibernationSettings() {
  try {
    const raw = fs.readFileSync(HIBERNATION_FILE, 'utf8');
    const s = JSON.parse(raw);
    if (s && typeof s === 'object') {
      currentHibernation = normalizeHibernationSettings(s);
      return;
    }
  } catch (_) { /* 无存档或损坏时用默认设置 */ }
  currentHibernation = defaultHibernationSettings();
}

function saveHibernationSettings() {
  try { fs.writeFileSync(HIBERNATION_FILE, JSON.stringify(currentHibernation, null, 2)); } catch (_) {}
}

/* ------------------------------------------------------------------ */
/* 界面设置：左栏宽度拖动后存盘，重启恢复（1.4.1）                    */
/* ------------------------------------------------------------------ */
function clampSidebarWidth(px) {
  const v = Math.round(Number(px) || SIDEBAR_DEFAULT);
  return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, v));
}

function normalizeUiSettings(s) {
  const out = JSON.parse(JSON.stringify(UI_DEFAULTS));
  if (!s || typeof s !== 'object') return out;
  for (const k of ['menu', 'sidebar', 'tab']) {
    const f = s.fonts && s.fonts[k];
    if (!f || typeof f !== 'object') continue;
    // 字体名进 CSS 变量前清洗引号/分号/花括号，防注入坏样式
    out.fonts[k].family = String(f.family || '').replace(/["';{}<>\\]/g, '').trim().slice(0, 60);
    const size = Math.round(Number(f.size));
    if (Number.isFinite(size)) out.fonts[k].size = Math.max(10, Math.min(22, size));
  }
  const gap = Math.round(Number(s.sidebarGap));
  if (Number.isFinite(gap)) out.sidebarGap = Math.max(0, Math.min(16, gap));
  return out;
}

function loadUiSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(UI_FILE, 'utf8'));
    if (s && typeof s === 'object') {
      sidebarWidth = clampSidebarWidth(s.sidebarWidth);
      uiSettings = normalizeUiSettings(s);
    }
  } catch (_) { /* 无存档或损坏时用默认宽与默认字体 */ }
}

let uiSaveTimer = null;
function saveUiSettingsSoon() {
  // 拖动中 IPC 高频到达，落盘防抖 300ms，只写最后一次的宽度
  if (uiSaveTimer) clearTimeout(uiSaveTimer);
  uiSaveTimer = setTimeout(() => {
    uiSaveTimer = null;
    try { fs.writeFileSync(UI_FILE, JSON.stringify({ sidebarWidth, ...uiSettings }, null, 2)); } catch (_) {}
  }, 300);
}

function applyProxyToSession(sess) {
  return sess.setProxy(buildProxyConfig(currentProxy)).catch(() => {});
}

function applyProxyToAllTabs() {
  for (const g of groups) {
    for (const t of g.tabs) {
      // 休眠中的标签没有视图可套：唤醒加载时走 loadTab 的代理路径。
      if (t.webContents) applyProxyToSession(t.webContents.session);
    }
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

// 记一笔「最近使用」：分级休眠按 lastUsedAt 排热备顺序（hibernation.js）。
function touchGroup(group) {
  if (group) group.lastUsedAt = Date.now();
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
// 统一校正网页视图可见性：只有激活标签可见。菜单是独立原生窗口
// （1.4.10），不再需要打开菜单时隐藏网页（1.4.8 的临时做法已移除）。
function applyTabVisibility() {
  for (const { tab } of flatTabs()) {
    if (tab.view) tab.view.setVisible(tab.id === activeTabId);
  }
}

function layout() {
  if (!mainWindow) return;
  const [w, h] = mainWindow.getContentSize();
  const th = TABBAR_HEIGHT + panelExtraHeight;
  // 标签栏视图铺满整窗：左侧组列 + 顶部标签/导航行；内容视图盖在右下区域之上
  if (tabbarView) tabbarView.setBounds({ x: 0, y: 0, width: w, height: h });
  for (const { tab } of flatTabs()) {
    if (tab.view) tab.view.setBounds({ x: sidebarWidth, y: th, width: Math.max(0, w - sidebarWidth), height: Math.max(0, h - th) });
  }
}

function publicState() {
  return {
    activeTabId,
    activeGroupId,
    maxGroups: MAX_GROUPS,
    sidebarWidth,
    ui: uiSettings,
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
      hibernated: !!g.hibernated,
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
  if (!wc) return; // 休眠中的标签没有 webContents 可读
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
  const tab = {
    id, title: '新标签页', url: url || NEW_TAB_URL, loading: false,
    canGoBack: false, canGoForward: false, loaded: false, view: null, webContents: null,
  };
  group.tabs.push(tab);
  buildTabView(group, tab, { load: true });
  return tab;
}

// 加载一个标签的页面：先套用代理、再生效后再加载，避免首个请求
// 抢在代理生效前发出（建标签、唤醒补加载都走这一条路径）。
function loadTab(tab) {
  if (!tab.webContents) return;
  tab.loaded = true;
  const wc = tab.webContents;
  applyProxyToSession(wc.session).then(() => wc.loadURL(tab.url).catch(() => {}));
}

// 给一个标签建视图并挂好全部事件。新建标签与休眠组唤醒重建共用。
// opts.load 为 false 时只建视图不加载页面：唤醒一组时只立即加载
// 该组的激活标签，其余标签等首次被激活时由 activateTab 补加载。
function buildTabView(group, tab, opts) {
  const load = !opts || opts.load !== false;
  // 关键：同组标签共享同一个持久化分区，组间分区不同、互不共享。
  const wrapped = createView({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    partition: group.partition,
  });
  const wc = wrapped.webContents;
  tab.view = wrapped;
  tab.webContents = wc;

  wc.on('page-title-updated', () => { updateTabFromWebContents(tab); pushState(); });
  wc.on('did-start-loading', () => { tab.loading = true; pushState(); });
  wc.on('did-stop-loading', () => { tab.loading = false; updateTabFromWebContents(tab); pushState(); });
  wc.on('did-navigate', () => { touchGroup(group); updateTabFromWebContents(tab); pushState(); });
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
    else if (key === ',' && input.type === 'keyDown') { openSettingsWindow('proxy'); } // 原菜单加速键 CmdOrCtrl+,（1.4.1 自绘菜单后靠此兜底）
    else if (key === 'tab') { cycleTab(input.shift ? -1 : 1); }
  });

  addViewToWindow(wrapped);
  // 只有当前激活标签可见，其余先藏好（activateTab 会再统一校正）。
  wrapped.setVisible(tab.id === activeTabId);
  if (load) loadTab(tab);
}

function createGroup() {
  if (groups.length >= MAX_GROUPS) return null;
  const group = {
    id: crypto.randomUUID(),
    partition: 'persist:group-' + crypto.randomUUID(),
    name: '',
    lastUsedAt: Date.now(),
    hibernated: false,
    activeTabId: null,
    tabs: [],
  };
  groups.push(group);
  const tab = createTabInGroup(group, NEW_TAB_URL);
  group.activeTabId = tab.id;
  return group;
}

/* ------------------------------------------------------------------ */
/* 分级休眠的执行侧（1.2.0 新增）：策略判定在 hibernation.js，这里   */
/* 只负责销毁/重建视图。休眠只拆视图，标签记录 {id,url,title} 与     */
/* 分区数据（登录态）一律保留，绝不碰 partition/session 数据。      */
/* ------------------------------------------------------------------ */
// 销毁一个标签的视图（休眠与关标签/关组共用）。
function destroyTabView(tab) {
  if (tab.view) {
    removeViewFromWindow(tab.view);
    tab.view.destroy();
  }
  tab.view = null;
  tab.webContents = null;
  tab.loading = false;
  tab.loaded = false;
}

function hibernateGroup(group) {
  if (group.hibernated) return;
  for (const t of group.tabs) destroyTabView(t);
  group.hibernated = true;
}

// 唤醒休眠组：组内每个标签都重建视图，但只立即加载 preferTabId
// 指定的标签（缺省为该组的激活标签），其余标签等首次被激活时
// 再由 activateTab 补加载，省掉整组一起重载的开销。
function wakeGroup(group, preferTabId) {
  if (!group.hibernated) return;
  group.hibernated = false;
  touchGroup(group);
  for (const t of group.tabs) {
    if (!t.view) buildTabView(group, t, { load: false });
  }
  const target = group.tabs.find((t) => t.id === preferTabId)
    || group.tabs.find((t) => t.id === group.activeTabId)
    || group.tabs[0];
  if (target) loadTab(target);
  layout();
}

// 每 CHECK_MS 跑一次：把策略判定点名的组睡掉。统一读当前休眠
// 设置：总开关关着就不睡任何组；热备数/闲置阈值走设置值。
function runHibernationPolicy() {
  if (!mainWindow) return;
  if (!currentHibernation.enabled) return;
  const metas = groups.map((g) => ({
    id: g.id,
    lastUsedAt: g.lastUsedAt || 0,
    isActive: g.id === activeGroupId,
    hibernated: !!g.hibernated,
  }));
  let changed = false;
  for (const id of planHibernation(metas, Date.now(), {
    hotGroups: currentHibernation.hotGroups,
    idleMs: currentHibernation.idleMinutes * 60 * 1000,
  })) {
    const g = findGroup(id);
    if (g) { hibernateGroup(g); changed = true; }
  }
  if (changed) pushState();
}

function activateTab(id) {
  const found = findTab(id);
  if (!found) return;
  const { group, tab } = found;
  if (group.hibernated) wakeGroup(group, id);
  if (!tab.view) buildTabView(group, tab, { load: false });
  // 唤醒时只加载了组激活标签：别的标签首次被激活时在这里补加载。
  if (!tab.loaded) loadTab(tab);
  touchGroup(group);
  activeGroupId = group.id;
  activeTabId = id;
  group.activeTabId = id;
  applyTabVisibility();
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
  touchGroup(found.group);
  if (found.group.hibernated) {
    wakeGroup(found.group, id); // 先写好新网址，唤醒加载的就是它
  } else if (found.tab.webContents) {
    found.tab.webContents.loadURL(url).catch(() => {});
    found.tab.loaded = true;
  }
  pushState();
}

function closeTab(id) {
  const found = findTab(id);
  if (!found) return;
  const { group, tab, indexInGroup } = found;
  const flatBefore = flatTabs();
  const flatIdx = flatBefore.findIndex(({ tab: t }) => t.id === id);
  group.tabs.splice(indexInGroup, 1);
  destroyTabView(tab);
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
    group.activeTabId = pickSameGroupTabId(group.tabs, indexInGroup);
  }
  if (groups.length === 0) {
    const g = createGroup();
    if (g) activateTab(g.tabs[0].id);
    return;
  }
  if (activeTabId === id) {
    // 优先停在原组激活相邻标签；原组已关空归档时才切到扁平相邻组。
    const sameGroupId = pickSameGroupTabId(group.tabs, indexInGroup);
    if (sameGroupId) {
      activateTab(sameGroupId);
    } else {
      const flatAfter = flatTabs();
      const next = flatAfter[Math.min(flatIdx, flatAfter.length - 1)];
      if (next) activateTab(next.tab.id);
    }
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
  for (const t of group.tabs) destroyTabView(t);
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
/* 组备份（1.3.0 新增）：顶部菜单「备份」导出/导入整组——组名、    */
/* 标签、全部 Cookie 与 localStorage 打包进单个 JSON（结构与纯     */
/* 逻辑见 group-backup.js）。取代 1.2.0 的按组「登录状态导入/      */
/* 导出」（只导 Cookie、挂在组右键上）。备份文件等同登录凭证，     */
/* 对话框里会明示妥善保管。                                        */
/*                                                                 */
/* localStorage 没有 session 级 API，只能逐站点开一个隐藏窗口      */
/* 读/写：窗口用该组分区 session、不显示、不碰组的标签视图，       */
/* 所以休眠组也照常采集/写回，不会被唤醒。单个站点打不开/超时/     */
/* 读写失败只计数跳过，不中断整组。                                 */
/*                                                                 */
/* 速度（1.3.1）：早期版本逐站串行打开首页等整页加载完，站点多时   */
/* 慢得离谱。现改为：只探 robots.txt（同 origin 的任意文档都能读   */
/* 该站的 localStorage，没必要扛首页的重量）、等 dom-ready 就读    */
/* （不等整页加载完）、5 个站点并发、单站硬超时 4 秒。              */
/* ------------------------------------------------------------------ */
const LS_LOAD_TIMEOUT_MS = 4000; // 逐站点打开的硬超时，到了就跳过该站
const LS_CONCURRENCY = 5; // localStorage 采集/写回的并发站点数

// 打开 url，等到 dom-ready（文档已建、localStorage 可读）就返回，
// 不等整页加载完；loadURL 先报错时给 dom-ready 留一点宽限（跳转
// 场景 loadURL 会先 reject、随后新导航照常 dom-ready）。
function loadOriginLight(win, url, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    const timer = setTimeout(() => finish(false), ms);
    win.webContents.once('dom-ready', () => { clearTimeout(timer); finish(true); });
    win.loadURL(url).catch(() => { setTimeout(() => finish(false), 600); });
  });
}

// 小并发池：items 逐个喂给 worker，最多 limit 个同时跑。
async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const i = next; next += 1;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
  return results;
}

// 用隐藏窗口打开 origin 的首页并在页面上下文里跑 fn(webContents)。
// 成功返回 { ok: true, value }，打开失败/超时/fn 抛错返回 { ok: false }。
async function withHiddenOriginPage(sess, origin, fn) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: sess,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  try {
    const loaded = await loadOriginLight(win, origin + '/robots.txt', LS_LOAD_TIMEOUT_MS);
    if (!loaded) return { ok: false };
    const value = await fn(win.webContents);
    return { ok: true, value };
  } catch (_) {
    return { ok: false };
  } finally {
    try { win.destroy(); } catch (_) {}
  }
}

// 采集一个分区的 localStorage：逐站点读 Object.entries，非空才记。
// 跳转后落点可能已不是目标站点：按实际落点 origin 记账，免得把
// 别站的数据记到这个站点名下。返回 { data, skipped }。
async function collectLocalStorage(sess, origins) {
  const data = {};
  let skipped = 0;
  const per = await mapPool(origins, LS_CONCURRENCY, async (origin) => {
    const r = await withHiddenOriginPage(sess, origin, async (wc) => {
      let actual = '';
      try { actual = new URL(wc.getURL()).origin; } catch (_) {}
      if (!actual || actual === 'null') return null;
      const entries = await wc.executeJavaScript('Object.entries(localStorage)');
      return { origin: actual, entries };
    });
    if (!r.ok || !r.value) return { failed: true };
    const obj = {};
    for (const pair of Array.isArray(r.value.entries) ? r.value.entries : []) {
      if (Array.isArray(pair) && typeof pair[0] === 'string') {
        obj[pair[0]] = typeof pair[1] === 'string' ? pair[1] : String(pair[1] == null ? '' : pair[1]);
      }
    }
    return { origin: r.value.origin, obj };
  });
  for (const item of per) {
    if (!item || item.failed) { skipped += 1; continue; }
    if (Object.keys(item.obj).length > 0) {
      data[item.origin] = { ...(data[item.origin] || {}), ...item.obj };
    }
  }
  return { data, skipped };
}

// 把 localStorage 写回一个分区：逐站点打开后 setItem。写回必须
// 落点就是目标站点，跳去了别站就跳过，免得把数据写错地方。
// 数据用双重 JSON.stringify 包成字符串字面量注入，不拼键名。
// 返回 { written, skipped }（按站点计）。
async function writeLocalStorage(sess, lsMap) {
  let written = 0;
  let skipped = 0;
  const jobs = Object.entries(lsMap || {})
    .filter(([, entries]) => entries && typeof entries === 'object' && Object.keys(entries).length > 0);
  const per = await mapPool(jobs, LS_CONCURRENCY, async ([origin, entries]) => {
    const r = await withHiddenOriginPage(sess, origin, async (wc) => {
      let actual = '';
      try { actual = new URL(wc.getURL()).origin; } catch (_) {}
      if (actual !== origin) return false;
      const literal = JSON.stringify(JSON.stringify(entries));
      await wc.executeJavaScript(
        '(() => { const d = JSON.parse(' + literal + ');'
        + ' for (const k of Object.keys(d)) { try { localStorage.setItem(k, d[k]); } catch (_) {} }'
        + ' return true; })()'
      );
      return true;
    });
    return !!(r.ok && r.value);
  });
  for (const okOne of per) { if (okOne) written += 1; else skipped += 1; }
  return { written, skipped };
}

// 把 Cookie 数组写进一个分区的 session（备份导入共用）。
async function writeCookies(sess, cookies) {
  let ok = 0;
  let failed = 0;
  for (const c of cookies || []) {
    const details = cookieToSetDetails(c);
    if (!details) { failed += 1; continue; }
    try { await sess.cookies.set(details); ok += 1; } catch (_) { failed += 1; }
  }
  return { ok, failed };
}

// 把一份备份组的登录信息（Cookie + localStorage）写进指定分区，
// 返回给结果框用的一句汇总。并入现有组与新建组共用这一条路径。
async function mergeBackupIntoPartition(partition, bg) {
  const sess = session.fromPartition(partition);
  await applyProxyToSession(sess);
  const ck = await writeCookies(sess, bg.cookies);
  const ls = await writeLocalStorage(sess, bg.localStorage);
  const parts = [`${ck.ok} 条 Cookie`];
  if (ck.failed) parts.push(`${ck.failed} 条 Cookie 写入失败`);
  parts.push(`localStorage ${ls.written} 个站点`);
  if (ls.skipped) parts.push(`${ls.skipped} 个站点没写成`);
  return parts.join('，');
}

/* ---------------- 导出：选择窗口 + 逐组采集 ---------------------- */
let backupWindow = null;

function openBackupExportWindow() {
  if (backupWindow && !backupWindow.isDestroyed()) {
    backupWindow.focus();
    return;
  }
  backupWindow = new BrowserWindow({
    width: 520,
    height: 560,
    minWidth: 420,
    minHeight: 360,
    parent: mainWindow,
    modal: true,
    title: '导出备份',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'persist:settings',
      preload: path.join(__dirname, 'backup-preload.js'),
    },
  });
  backupWindow.on('closed', () => { backupWindow = null; });
  backupWindow.setMenu(null);
  // 选择窗口是表单页：右键只出编辑段，与设置窗口同口径。
  attachPageContextMenu(backupWindow.webContents, null, { includeNav: false, includeInspect: false });
  backupWindow.loadFile(path.join(__dirname, 'backup.html'));
}

// 选择窗口的组清单：活着的组在前、已关闭名单在后。ref 是主进程
// 内部引用（live:<组id> / closed:<名单条目id>），渲染进程原样带回。
function backupGroupList() {
  const list = [];
  for (const g of groups) {
    list.push({
      ref: 'live:' + g.id,
      name: g.name || '',
      closed: false,
      tabCount: g.tabs.filter((t) => t.url && t.url.length > 0).length,
    });
  }
  for (const e of closedGroups) {
    list.push({ ref: 'closed:' + e.id, name: e.name || '', closed: true, tabCount: e.tabs.length });
  }
  return list;
}

// 采集一组：标签记录 + 按导出内容勾选采集 Cookie / localStorage
// （1.3.2 起导出窗口可选内容，默认只导 Cookie；localStorage 逐站
// 采集较慢，不勾就不采）。
async function collectGroupBackup(ref, opts) {
  let name = '';
  let closed = false;
  let partition = '';
  let tabs = [];
  if (typeof ref === 'string' && ref.startsWith('live:')) {
    const g = findGroup(ref.slice(5));
    if (!g) return null;
    name = g.name || '';
    partition = g.partition;
    tabs = g.tabs.map((t) => ({ title: t.title || '', url: t.url || '' }));
  } else if (typeof ref === 'string' && ref.startsWith('closed:')) {
    const e = findClosed(closedGroups, ref.slice(7));
    if (!e) return null;
    name = e.name || '';
    closed = true;
    partition = e.partition;
    tabs = e.tabs.map((t) => ({ title: t.title || '', url: t.url || '' }));
  } else {
    return null;
  }
  const sess = session.fromPartition(partition);
  await applyProxyToSession(sess);
  let cookies = [];
  if (opts.includeCookies) {
    try { cookies = await sess.cookies.get({}); } catch (_) { cookies = []; }
  }
  let ls = { data: {}, skipped: 0 };
  if (opts.includeLocalStorage) {
    ls = await collectLocalStorage(sess, originsForGroup({ tabs, cookies }));
  }
  return {
    data: { name, closed, tabs, cookies, localStorage: ls.data },
    stats: {
      name: name || '未命名组',
      cookies: cookies.length,
      lsOrigins: Object.keys(ls.data).length,
      lsSkipped: ls.skipped,
    },
  };
}

async function doExportBackup(refs, options) {
  const opts = {
    includeCookies: !options || options.cookies !== false,
    includeLocalStorage: !!(options && options.localStorage),
  };
  const parent = backupWindow && !backupWindow.isDestroyed() ? backupWindow : mainWindow;
  const picked = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const one = await collectGroupBackup(ref, opts);
    if (one) picked.push(one);
  }
  if (picked.length === 0) {
    return { ok: false, error: '所选组都已不存在，请关掉窗口重新打开再试。' };
  }
  const backup = serializeBackup(picked.map((p) => p.data), Date.now());
  const now = new Date();
  const ymd = String(now.getFullYear())
    + String(now.getMonth() + 1).padStart(2, '0')
    + String(now.getDate()).padStart(2, '0');
  const { canceled, filePath } = await dialog.showSaveDialog(parent, {
    title: '导出组备份',
    message: '备份文件包含所选组的组名、标签与勾选的登录信息，等同登录凭证，请妥善保管、不要外传。',
    defaultPath: `multibrowser-backup-${ymd}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { canceled: true };
  try {
    await fs.promises.writeFile(filePath, JSON.stringify(backup, null, 2), 'utf8');
  } catch (_) {
    return { ok: false, error: '写入文件失败，请换个位置再试。' };
  }
  const totalSkipped = opts.includeLocalStorage
    ? picked.reduce((n, p) => n + p.stats.lsSkipped, 0)
    : 0;
  await dialog.showMessageBox(parent, {
    type: 'info', title: '导出完成',
    message: `已导出 ${picked.length} 组备份。`,
    detail: picked
      .map((p) => {
        const parts = [];
        if (opts.includeCookies) parts.push(`${p.stats.cookies} 条 Cookie`);
        if (opts.includeLocalStorage) parts.push(`localStorage ${p.stats.lsOrigins} 个站点`);
        return `「${p.stats.name}」：${parts.join('，')}`;
      })
      .join('\n')
      + (totalSkipped ? `\n另有 ${totalSkipped} 个站点的 localStorage 没读到（打不开或超时），已跳过。` : ''),
    buttons: ['好'], noLink: true,
  });
  return { ok: true };
}

/* ---------------- 导入：同名并入、无同名新建 ---------------------- */
// 新建组导入：先写登录信息再建标签——页面第一次加载就带着登录
// 态，不会先被站点当未登录跳去登录页。只把本组在组内的激活标签
// 设为第一个，不抢用户当前正在看的组。
async function createGroupFromBackup(bg) {
  const group = {
    id: crypto.randomUUID(),
    partition: 'persist:group-' + crypto.randomUUID(),
    name: normalizeGroupName(bg.name),
    lastUsedAt: Date.now(),
    hibernated: false,
    activeTabId: null,
    tabs: [],
  };
  groups.push(group);
  const summary = await mergeBackupIntoPartition(group.partition, bg);
  const tabs = bg.tabs.length > 0 ? bg.tabs : [{ title: '', url: NEW_TAB_URL }];
  for (const t of tabs) createTabInGroup(group, t.url);
  group.activeTabId = group.tabs[0] ? group.tabs[0].id : null;
  return summary;
}

async function importBackup() {
  if (!mainWindow) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '导入组备份',
    message: '选择本应用导出的组备份 JSON。同名组只并入 Cookie 与 localStorage（不动组名与现有标签），没有同名组时按备份新建组。',
    properties: ['openFile'],
    filters: [
      { name: '备份文件', extensions: ['json'] },
      { name: '全部文件', extensions: ['*'] },
    ],
  });
  if (canceled || !filePaths || filePaths.length === 0) return;
  let text = '';
  try {
    text = await fs.promises.readFile(filePaths[0], 'utf8');
  } catch (_) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error', title: '导入失败',
      message: '读不到所选文件。',
      buttons: ['好'], noLink: true,
    });
    return;
  }
  const parsed = parseBackup(text);
  if (parsed.error) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error', title: '导入失败',
      message: parsed.error,
      buttons: ['好'], noLink: true,
    });
    return;
  }
  if (parsed.groups.length === 0) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info', title: '导入完成',
      message: '这份备份里没有任何组。',
      buttons: ['好'], noLink: true,
    });
    return;
  }
  const lines = [];
  let created = 0;
  let merged = 0;
  let failed = 0;
  for (const raw of parsed.groups) {
    // 匹配与建组都用归一化后的组名（活组名入库时已归一化）；
    // 每组现查现定：前面刚新建的同名组，后面同名备份会并入它。
    const bg = { ...raw, name: normalizeGroupName(raw.name) || raw.name };
    const plan = planImport([bg],
      groups.map((g) => g.name || ''),
      closedGroups.map((e) => e.name || ''))[0];
    try {
      if (plan.action === 'merge-live') {
        const g = groups.find((x) => (x.name || '') === bg.name);
        const summary = await mergeBackupIntoPartition(g.partition, bg);
        // 刷新该组已加载的标签让新登录态生效；休眠组没有活页面，不唤醒。
        for (const t of g.tabs) {
          if (t.webContents && t.loaded) t.webContents.reload();
        }
        merged += 1;
        lines.push(`「${bg.name}」：已并入现有组（${summary}）`);
      } else if (plan.action === 'merge-closed') {
        const e = closedGroups.find((x) => (x.name || '') === bg.name);
        const summary = await mergeBackupIntoPartition(e.partition, bg);
        merged += 1;
        lines.push(`「${bg.name}」：已并入已关闭的组（${summary}），组保持关闭`);
      } else {
        if (groups.length >= MAX_GROUPS) throw new Error(`组数已达上限（${MAX_GROUPS}）`);
        const summary = await createGroupFromBackup(bg);
        created += 1;
        lines.push(`「${bg.name}」：已新建组（${summary}）`);
      }
    } catch (err) {
      failed += 1;
      lines.push(`「${bg.name}」：失败（${(err && err.message) || '未知错误'}）`);
    }
  }
  pushState();
  await dialog.showMessageBox(mainWindow, {
    type: failed ? 'warning' : 'info', title: '导入完成',
    message: `导入完成：新建 ${created} 组，并入 ${merged} 组${failed ? `，失败 ${failed} 组` : ''}。`,
    detail: lines.join('\n'),
    buttons: ['好'], noLink: true,
  });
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
  const group = {
    id: entry.id, partition: entry.partition, name: entry.name || '',
    lastUsedAt: Date.now(), hibernated: false, activeTabId: null, tabs: [],
  };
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
    else if (key === ',' && input.type === 'keyDown') { openSettingsWindow('proxy'); }
  });
  addViewToWindow(wrapped);
  wrapped.webContents.loadFile(path.join(__dirname, 'tabbar.html'));
  wrapped.webContents.on('did-finish-load', pushState);
}

/* ------------------------------------------------------------------ */
/* 菜单与代理设置窗口                                                  */
/* ------------------------------------------------------------------ */
function openSettingsWindow(section) {
  const sec = ['hibernation', 'appearance'].includes(section) ? section : 'proxy';
  const title = sec === 'hibernation' ? '休眠设置' : sec === 'appearance' ? '界面设置' : '代理设置';
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.setTitle(title);
    settingsWindow.webContents.send('settings:section', sec);
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 620,
    height: sec === 'hibernation' ? 480 : sec === 'appearance' ? 700 : 640,
    minWidth: 520,
    minHeight: 420,
    parent: mainWindow,
    modal: true,
    title,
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
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'), { query: { section: sec } });
}

/* ------------------------------------------------------------------ */
/* 独立原生菜单窗口（1.4.10）：设置/备份/编辑下拉改 frameless 子窗口， */
/* 盖在网页视图之上，打开时网页区不再空白（替代 1.4.8 隐藏网页做法）。 */
/* 窗口复用一个：定位跟随按钮（DIP 坐标，多屏按 workArea 钳制），     */
/* 失焦/Esc/主窗口移动缩放关闭，点选项回传 action 在主进程执行。       */
/* ------------------------------------------------------------------ */
const MENUS = [
  { label: '设置', items: [
    { label: '代理设置...', action: 'proxy-settings', accel: 'Ctrl+,' },
    { label: '休眠设置...', action: 'hibernation-settings' },
    { label: '界面设置...', action: 'appearance-settings' },
    { sep: true },
    { label: '退出', action: 'quit' },
  ] },
  { label: '备份', items: [
    { label: '导出备份...', action: 'export-backup' },
    { label: '导入备份...', action: 'import-backup' },
  ] },
  { label: '编辑', items: [
    { label: '撤销', action: 'undo', accel: 'Ctrl+Z' },
    { label: '重做', action: 'redo', accel: 'Ctrl+Y' },
    { sep: true },
    { label: '剪切', action: 'cut', accel: 'Ctrl+X' },
    { label: '复制', action: 'copy', accel: 'Ctrl+C' },
    { label: '粘贴', action: 'paste', accel: 'Ctrl+V' },
    { label: '全选', action: 'select-all', accel: 'Ctrl+A' },
  ] },
];
const MENU_SHADOW_PAD = 10; // menu.html 外层留白（阴影），定位时扣除

function notifyMenuState() {
  if (tabbarView && !tabbarView.webContents.isDestroyed()) {
    tabbarView.webContents.send('tabs:menu-state', openMenuName);
  }
}

function ensureMenuWindow() {
  if (menuWindow && !menuWindow.isDestroyed()) return menuWindow;
  menuWindow = new BrowserWindow({
    parent: mainWindow || undefined,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'menu-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      // 菜单窗常驻隐藏复用：关后台节流，隐藏期间渲染进程的定时器/
      // rAF 不被暂停，二次打开时尺寸上报不卡死（与 menu.js 同步
      // 上报双保险，修 1.4.10 失焦关闭后菜单再也打不开）。
      backgroundThrottling: false,
    },
  });
  menuWindow.setMenu(null);
  menuWindow.on('blur', () => {
    // 失焦关闭；记下关闭的菜单名与时间，紧接着的同按钮 click 视为
    // 「点按钮关闭」而非重新打开（blur 先于 click 到达）。
    if (openMenuName) menuBlurClosed = { name: openMenuName, at: Date.now() };
    closeMenuWindow();
  });
  menuWindow.on('closed', () => { menuWindow = null; openMenuName = null; notifyMenuState(); });
  menuWindow.loadFile(path.join(__dirname, 'menu.html'));
  return menuWindow;
}

function closeMenuWindow() {
  if (!openMenuName && !(menuWindow && menuWindow.isVisible())) return;
  openMenuName = null;
  menuAnchor = null;
  if (menuWindow && !menuWindow.isDestroyed() && menuWindow.isVisible()) menuWindow.hide();
  notifyMenuState();
}

function openMenuWindow(name, rect, switchOnly) {
  const menu = MENUS.find((m) => m.label === name);
  if (!menu || !mainWindow || mainWindow.isDestroyed()) return;
  if (openMenuName === name) { if (!switchOnly) closeMenuWindow(); return; }
  if (switchOnly && !openMenuName) return; // 悬停切换只在已有菜单打开时生效
  if (!switchOnly && menuBlurClosed && menuBlurClosed.name === name && Date.now() - menuBlurClosed.at < 350) {
    menuBlurClosed = null; // 点同一按钮关闭：吞掉这次 click 的打开
    return;
  }
  openMenuName = name;
  menuAnchor = rect && typeof rect === 'object' ? rect : { x: 8, y: 0, width: 60, height: 38 };
  const win = ensureMenuWindow();
  const send = () => {
    if (!win.isDestroyed() && openMenuName === name) {
      win.webContents.send('menu:show', { items: menu.items, ui: uiSettings });
    }
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
  notifyMenuState();
}

// 菜单渲染进程上报实际尺寸后定位并显示：按钮左对齐、菜单栏下沿，
// 按按钮所在显示器 workArea 钳制（多屏/DPI 均走 DIP 坐标）。
ipcMain.on('menu:size', (_e, w, h) => {
  if (!menuWindow || menuWindow.isDestroyed() || !openMenuName || !mainWindow) return;
  const width = Math.max(120, Math.round(Number(w) || 240));
  const height = Math.max(40, Math.round(Number(h) || 120));
  const content = mainWindow.getContentBounds();
  let x = Math.round(content.x + (Number(menuAnchor.x) || 0) - MENU_SHADOW_PAD);
  let y = Math.round(content.y + 38 - MENU_SHADOW_PAD); // 菜单栏高 38
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
  x = Math.min(Math.max(x, area.x), area.x + Math.max(0, area.width - width));
  y = Math.min(Math.max(y, area.y), area.y + Math.max(0, area.height - height));
  menuWindow.setBounds({ x, y, width, height });
  menuWindow.show();
  menuWindow.focus();
});

ipcMain.on('menu:pick', (_e, action) => {
  closeMenuWindow();
  handleMenuAction(action);
});
ipcMain.on('menu:close', () => {
  closeMenuWindow();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
});

function handleMenuAction(action) {
  // 菜单动作（Windows/Linux 自绘菜单栏）；编辑类作用于标签栏
  // webContents 当前聚焦的输入框（地址栏/改名框），菜单窗口虽短暂
  // 拿焦点，输入框选区仍保留；执行前把焦点还给主窗口与标签栏。
  const wc = tabbarView ? tabbarView.webContents : null;
  const editActions = ['undo', 'redo', 'cut', 'copy', 'paste', 'select-all'];
  if (editActions.includes(action)) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    if (wc && !wc.isDestroyed()) wc.focus();
  }
  switch (action) {
    case 'proxy-settings': openSettingsWindow('proxy'); break;
    case 'hibernation-settings': openSettingsWindow('hibernation'); break;
    case 'appearance-settings': openSettingsWindow('appearance'); break;
    case 'quit': app.quit(); break;
    case 'export-backup': openBackupExportWindow(); break;
    case 'import-backup': importBackup(); break;
    case 'undo': if (wc) wc.undo(); break;
    case 'redo': if (wc) wc.redo(); break;
    case 'cut': if (wc) wc.cut(); break;
    case 'copy': if (wc) wc.copy(); break;
    case 'paste': if (wc) wc.paste(); break;
    case 'select-all': if (wc) wc.selectAll(); break;
    default: break;
  }
}

function buildMenu() {
  // 1.4.1：Windows/Linux 原生菜单字号不可控且太小，改 tabbar 内
  // 自绘菜单栏（大字号），原生菜单隐藏；菜单动作走 tabs:menu-action
  // IPC，加速键 CmdOrCtrl+, 由 before-input-event 兜底。macOS 的
  // 菜单栏在系统顶部（字号正常），且编辑 role 是 Cmd+C/V 的命门
  // （1.2.0 修复），保留原生菜单、自绘菜单栏在 Mac 上不显示。
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: '设置',
      submenu: [
        { label: '代理设置...', accelerator: 'CmdOrCtrl+,', click: () => openSettingsWindow('proxy') },
        { label: '休眠设置...', click: () => openSettingsWindow('hibernation') },
        { label: '界面设置...', click: () => openSettingsWindow('appearance') },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      // 组备份（1.3.0）：整组导出/导入收在这里，不再挂组右键。
      label: '备份',
      submenu: [
        { label: '导出备份...', click: () => openBackupExportWindow() },
        { label: '导入备份...', click: () => { importBackup(); } },
      ],
    },
    {
      // 「编辑」菜单不可省（1.2.0 修复）：macOS 上复制/粘贴/剪切/
      // 全选/撤销的快捷键靠应用菜单里的 role 角色项触发，缺了它
      // 地址栏、组改名框、设置表单、网页内输入框的 Cmd+C/V 全部
      // 失效（Windows 走原生编辑控件，所以一直没暴露）。快捷键由
      // role 自带，不要手写 accelerator 以免冲突。
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  loadProxySettings();
  loadHibernationSettings();
  loadUiSettings();
  buildMenu();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: '多分组浏览器',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('resize', () => { closeMenuWindow(); layout(); });
  mainWindow.on('move', () => closeMenuWindow()); // 主窗口移动/缩放时关菜单，避免菜单悬空错位（1.4.10）
  mainWindow.on('minimize', () => closeMenuWindow());
  // 关闭整个程序要确认（1.1.8）：点窗口 × 先弹确认框，确认后才真关。
  let quitConfirmed = false;
  mainWindow.on('close', (e) => {
    if (quitConfirmed) return;
    e.preventDefault();
    dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '关闭程序',
      message: '确定关闭多分组浏览器吗？',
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
    // lastUsedAt 按存档顺序种子化：第一组最新、其余依次略旧，让
    // 「最近使用」近似存档序，休眠的热备集合先保住排前面的组。
    let seedIdx = 0;
    for (const s of saved) {
      const group = {
        id: s.id, partition: s.partition, name: s.name || '',
        lastUsedAt: Date.now() - seedIdx * 1000, hibernated: false,
        activeTabId: null, tabs: [],
      };
      seedIdx += 1;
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
ipcMain.on('tabs:sidebar-width', (_e, px) => {
  // 左栏拖宽（1.4.1）：渲染进程拖动中实时上报，内容视图跟随 relayout
  const v = clampSidebarWidth(px);
  if (v !== sidebarWidth) { sidebarWidth = v; layout(); saveUiSettingsSoon(); }
});
ipcMain.on('tabs:open-menu', (_e, name, rect, switchOnly) => openMenuWindow(name, rect, !!switchOnly));
ipcMain.on('tabs:menu-action', (_e, action) => handleMenuAction(action));
ipcMain.on('tabs:reorder-groups', (_e, orderedIds) => reorderGroups(orderedIds));
ipcMain.on('tabs:activate', (_e, id) => activateTab(id));
ipcMain.on('tabs:activate-group', (_e, id) => activateGroup(id));
ipcMain.on('tabs:navigate', (_e, id, input) => navigateTab(id, input));
ipcMain.on('tabs:prewarm-group', (_e, id) => {
  // 预热（1.2.0）：鼠标悬停组标志时后台唤醒该组，不切换激活、
  // 不改可见性；顺手刷新 lastUsedAt，让它在热备排序里靠前。
  // 休眠总开关关着、或预热单独关着，都直接忽略。
  if (!currentHibernation.enabled || !currentHibernation.prewarm) return;
  const g = findGroup(id);
  if (!g) return;
  touchGroup(g);
  if (g.hibernated) { wakeGroup(g); pushState(); }
});
ipcMain.on('tabs:back', (_e, id) => {
  const f = findTab(id);
  if (!f) return;
  if (f.group.hibernated) { wakeGroup(f.group, id); pushState(); }
  if (f.tab.webContents && canGoBack(f.tab.webContents)) f.tab.webContents.goBack();
});
ipcMain.on('tabs:forward', (_e, id) => {
  const f = findTab(id);
  if (!f) return;
  if (f.group.hibernated) { wakeGroup(f.group, id); pushState(); }
  if (f.tab.webContents && canGoForward(f.tab.webContents)) f.tab.webContents.goForward();
});
ipcMain.on('tabs:reload', (_e, id) => {
  const f = findTab(id);
  if (!f) return;
  if (f.group.hibernated) { wakeGroup(f.group, id); pushState(); }
  if (!f.tab.webContents) return;
  if (f.tab.loaded) f.tab.webContents.reload();
  else loadTab(f.tab); // 视图在但还没加载过：刷新等于首次加载
});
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

ipcMain.handle('ui:get', () => uiSettings);
ipcMain.handle('ui:set', (_e, s) => {
  // 界面设置（1.4.2）：清洗钳制后存盘并广播，标签栏即时应用 CSS 变量
  uiSettings = normalizeUiSettings(s);
  saveUiSettingsSoon();
  pushState();
  return { ok: true, settings: uiSettings };
});

ipcMain.handle('hibernation:get', () => currentHibernation);
ipcMain.handle('hibernation:set', (_e, s) => {
  const error = validateHibernationSettings(s);
  if (error) return { ok: false, error };
  const wasEnabled = currentHibernation.enabled;
  currentHibernation = normalizeHibernationSettings(s);
  saveHibernationSettings();
  // 改完立即生效：总开关由开变关，把已休眠的组全部唤醒；
  // 仍开着时按新参数立刻跑一次策略检查（多睡的睡、该醒的靠
  // 热备排序在下一次唤醒/预热时处理，这里只负责往睡里收）。
  if (wasEnabled && !currentHibernation.enabled) {
    let woke = false;
    for (const g of groups) {
      if (g.hibernated) { wakeGroup(g); woke = true; }
    }
    if (woke) pushState();
  } else if (currentHibernation.enabled) {
    runHibernationPolicy();
  }
  return { ok: true };
});

ipcMain.handle('backup:list', () => backupGroupList());
ipcMain.handle('backup:export', (_e, refs, options) => doExportBackup(refs, options));
ipcMain.on('backup:close', () => {
  if (backupWindow && !backupWindow.isDestroyed()) backupWindow.close();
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

app.whenReady().then(() => {
  createWindow();
  setInterval(runHibernationPolicy, CHECK_MS); // 分级休眠策略检查（1.2.0）
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
