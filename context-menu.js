'use strict';
// 右键菜单的纯函数模块（不依赖 Electron，可用普通 node 直接测试）。
// 只负责「根据右键点到的东西，该出哪些菜单项」：返回描述数组，
// 主进程再把描述映射成 Electron 的 MenuItem 并绑定实际动作。
//
// 描述项两种：
//   { kind: 'separator' }
//   { kind: 'action', action: <动作名>, label: <显示文字>, enabled: <bool> }
//
// 页面菜单的 params 取 Electron context-menu 事件参数的子集：
//   { linkURL, mediaType, srcURL, selectionText, isEditable,
//     editFlags: { canUndo, canRedo, canCut, canCopy, canPaste, canSelectAll } }
// nav 是 { canGoBack, canGoForward }。
// opts: { includeNav = true, includeInspect = true }——设置窗口这类
// 非网页内容只出编辑/选区段落时把两者关掉。

const SEARCH_LABEL_MAX = 24; // 「搜索 “…”」里选区文字最长显示

function sectionLink(p) {
  if (!p.linkURL) return [];
  return [
    { kind: 'action', action: 'open-link-in-group-tab', label: '在同组新标签中打开链接', enabled: true },
    { kind: 'action', action: 'copy-link', label: '复制链接地址', enabled: true },
  ];
}

function sectionMedia(p) {
  if (p.mediaType !== 'image' || !p.srcURL) return [];
  return [
    { kind: 'action', action: 'copy-image', label: '复制图片', enabled: true },
    { kind: 'action', action: 'save-image', label: '图片另存为…', enabled: true },
  ];
}

function sectionSelection(p) {
  const text = (p.selectionText || '').trim();
  if (!text) return [];
  const shown = text.length > SEARCH_LABEL_MAX ? text.slice(0, SEARCH_LABEL_MAX) + '…' : text;
  return [
    { kind: 'action', action: 'copy-selection', label: '复制', enabled: true },
    { kind: 'action', action: 'search-selection', label: `搜索 “${shown}”`, enabled: true },
  ];
}

function sectionEditable(p) {
  if (!p.isEditable) return [];
  const f = p.editFlags || {};
  const items = [];
  if (f.canUndo) items.push({ kind: 'action', action: 'undo', label: '撤销', enabled: true });
  if (f.canRedo) items.push({ kind: 'action', action: 'redo', label: '重做', enabled: true });
  if (items.length) items.push({ kind: 'separator' });
  items.push({ kind: 'action', action: 'cut', label: '剪切', enabled: !!f.canCut });
  items.push({ kind: 'action', action: 'copy', label: '复制', enabled: !!f.canCopy });
  items.push({ kind: 'action', action: 'paste', label: '粘贴', enabled: !!f.canPaste });
  items.push({ kind: 'action', action: 'select-all', label: '全选', enabled: !!f.canSelectAll });
  return items;
}

function sectionNav(nav) {
  const n = nav || {};
  return [
    { kind: 'action', action: 'back', label: '后退', enabled: !!n.canGoBack },
    { kind: 'action', action: 'forward', label: '前进', enabled: !!n.canGoForward },
    { kind: 'action', action: 'reload', label: '刷新页面', enabled: true },
  ];
}

// 把若干段落拼成最终菜单：段间加分隔线，绝不出现首尾分隔线或双分隔线。
function joinSections(sections) {
  const out = [];
  for (const sec of sections) {
    if (!sec || sec.length === 0) continue;
    if (out.length) out.push({ kind: 'separator' });
    out.push(...sec);
  }
  // 段内部分隔线（如编辑段的撤销/重做之后）若恰好落在末尾，去掉
  while (out.length && out[out.length - 1].kind === 'separator') out.pop();
  return out;
}

function buildPageMenuItems(params, nav, opts) {
  const p = params || {};
  const o = opts || {};
  const sections = [];
  // 输入框里选中了文字时，编辑段优先于选区段（Chrome 也是这个顺序感）
  if (p.isEditable) {
    sections.push(sectionEditable(p));
  } else {
    sections.push(sectionLink(p), sectionMedia(p), sectionSelection(p));
  }
  if (o.includeNav !== false) sections.push(sectionNav(nav));
  if (o.includeInspect !== false) {
    sections.push([{ kind: 'action', action: 'inspect', label: '检查元素', enabled: true }]);
  }
  return joinSections(sections);
}

// 标签右键菜单。info:
//   { url, indexInGroup, tabCountInGroup }
// 「关闭其他」在组里还有别的标签时可用；「关闭右侧」在右侧还有标签时可用。
function buildTabMenuItems(info) {
  const i = info || {};
  const items = [
    { kind: 'action', action: 'close-tab', label: '关闭标签页', enabled: true },
    {
      kind: 'action', action: 'close-other-tabs', label: '关闭其他标签页',
      enabled: (i.tabCountInGroup || 0) > 1,
    },
    {
      kind: 'action', action: 'close-tabs-to-right', label: '关闭右侧标签页',
      enabled: typeof i.indexInGroup === 'number' && typeof i.tabCountInGroup === 'number'
        && i.indexInGroup < i.tabCountInGroup - 1,
    },
  ];
  if (i.url && i.url !== 'about:blank') {
    items.push({ kind: 'separator' });
    items.push({ kind: 'action', action: 'copy-url', label: '复制页面网址', enabled: true });
  }
  return items;
}

// 组标志右键菜单。1.2.0 起带登录状态导入/导出（只导 Cookie，
// 纯逻辑见 session-transfer.js，主进程负责对话框与 session API）。
function buildGroupMenuItems(info) {
  const i = info || {};
  return [
    { kind: 'action', action: 'new-tab-in-group', label: '在本组新建标签', enabled: true },
    { kind: 'action', action: 'rename-group', label: '重命名该组…', enabled: true },
    { kind: 'separator' },
    { kind: 'action', action: 'export-session', label: '导出登录状态…', enabled: true },
    { kind: 'action', action: 'import-session', label: '导入登录状态…', enabled: true },
    { kind: 'separator' },
    {
      kind: 'action', action: 'close-group', label: '关闭该组',
      enabled: i.canCloseGroup !== false,
    },
  ];
}

module.exports = { buildPageMenuItems, buildTabMenuItems, buildGroupMenuItems };
