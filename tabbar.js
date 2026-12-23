'use strict';
// 标签栏渲染逻辑：只负责展示主进程发来的状态，并把点击/回车发回去。
// 状态结构：{ activeTabId, activeGroupId, maxGroups, proxyLabel,
//             groups: [{ id, label, color, name, hibernated, activeTabId, tabs: [...] }] }
const tabrow = document.getElementById('tabrow');
const sidebar = document.getElementById('sidebar');
const grouplist = document.getElementById('grouplist');
const urlInput = document.getElementById('url');
const backBtn = document.getElementById('back');
const fwdBtn = document.getElementById('forward');
const reloadBtn = document.getElementById('reload');
const closedBtn = document.getElementById('closedbtn');
const closedPanel = document.getElementById('closedpanel');
const closedList = document.getElementById('closedlist');
const cpHint = document.getElementById('cphint');
const cpClose = document.getElementById('cpclose');
const menubar = document.getElementById('menubar');
const splitter = document.getElementById('splitter');
if (window.tabsApi.platform === 'darwin') document.body.classList.add('darwin');

let state = { activeTabId: null, activeGroupId: null, maxGroups: 10, groups: [], closedGroups: [] };
let closedPanelOpen = false; // 「已关闭的组」面板是否展开
let editingClosedId = null; // 正在面板里改名的已关闭组；改名期间暂停面板重渲染
let closedHint = ''; // 面板内的临时提示（如组已满无法恢复）
let urlEditing = false; // 地址栏正在被用户编辑时，不被状态刷新打断
let editingGroupId = null; // 正在就地改名的组；改名期间暂停重渲染，避免输入框被状态刷新冲掉
let dragCandidate = null; // 按下组标签但还没拖出门槛：{ id, el, startY }
let dragging = null; // 正在拖动的组：{ id, el, targetIndex }；拖动期间暂停重渲染
let suppressMarkClickUntil = 0; // 拖完松手后的那次 click 要压掉，别误触发切换组

function findActiveTab() {
  for (const g of state.groups) {
    const t = g.tabs.find((x) => x.id === state.activeTabId);
    if (t) return t;
  }
  return null;
}

function startEditGroupName(id) {
  if (editingGroupId === id) return;
  if (!state.groups.some((g) => g.id === id)) return;
  editingGroupId = id;
  render();
  const input = grouplist.querySelector('.gname-edit');
  if (input) { input.focus(); input.select(); }
}

function finishEditGroupName(commit, id, value) {
  if (editingGroupId !== id) return;
  editingGroupId = null;
  if (commit) window.tabsApi.renameGroup(id, value); // 主进程会回推新状态触发重渲染
  else render();
}

/* ------------------------------------------------------------------ */
/* 组拖动换位：按住组标志或组名横向拖。拖过门槛后整组浮起跟随指针，  */
/* 其他组不挪窝，只用插入指示线标出落点；松手把新顺序发给主进程     */
/* 存盘并由状态回推重画。单击（切换组）/双击（改名）靠门槛区分。     */
/* ------------------------------------------------------------------ */
const DRAG_THRESHOLD = 6; // px，超过才算拖动

function beginGroupDrag(e, id, el) {
  if (e.button !== 0 || editingGroupId || dragging) return;
  dragCandidate = { id, el, startY: e.clientY };
}

function groupEls() {
  return [...grouplist.querySelectorAll('.group')];
}

// 按指针纵坐标算落点下标（在「去掉被拖组之后」的序列里的插入位置）。
function dragTargetIndex(pointerY) {
  const others = groupEls().filter((el) => el.dataset.groupId !== dragging.id);
  for (let i = 0; i < others.length; i++) {
    const r = others[i].getBoundingClientRect();
    if (pointerY < r.top + r.height / 2) return i;
  }
  return others.length;
}

function paintDragIndicator(targetIndex) {
  const others = groupEls().filter((el) => el.dataset.groupId !== dragging.id);
  for (const el of others) el.classList.remove('drag-over-top', 'drag-over-bottom');
  if (others.length === 0) return;
  if (targetIndex >= others.length) {
    others[others.length - 1].classList.add('drag-over-bottom');
  } else {
    others[targetIndex].classList.add('drag-over-top');
  }
}

window.addEventListener('pointermove', (e) => {
  if (!dragCandidate && !dragging) return;
  if (!dragging && dragCandidate) {
    if (Math.abs(e.clientY - dragCandidate.startY) < DRAG_THRESHOLD) return;
    dragging = { id: dragCandidate.id, el: dragCandidate.el, targetIndex: null };
    dragging.el.classList.add('dragging');
  }
  if (dragging) {
    const dy = e.clientY - dragCandidate.startY;
    dragging.el.style.transform = `translateY(${dy}px)`;
    dragging.targetIndex = dragTargetIndex(e.clientY);
    paintDragIndicator(dragging.targetIndex);
    // 拖到组列上下边缘时自动纵向滚动
    const sbRect = sidebar.getBoundingClientRect();
    if (e.clientY < sbRect.top + 40) sidebar.scrollTop -= 10;
    else if (e.clientY > sbRect.bottom - 40) sidebar.scrollTop += 10;
  }
});

window.addEventListener('pointerup', () => {
  if (dragging) {
    const { id, el, targetIndex } = dragging;
    el.classList.remove('dragging');
    el.style.transform = '';
    for (const other of groupEls()) other.classList.remove('drag-over-top', 'drag-over-bottom');
    dragging = null;
    dragCandidate = null;
    suppressMarkClickUntil = Date.now() + 250;
    // 把被拖组从旧顺序里摘出、插到落点，发全序给主进程
    const ids = state.groups.map((g) => g.id);
    const from = ids.indexOf(id);
    if (from !== -1 && typeof targetIndex === 'number') {
      ids.splice(from, 1);
      ids.splice(targetIndex, 0, id);
      if (ids.some((x, i) => x !== state.groups[i].id)) {
        window.tabsApi.reorderGroups(ids);
        return; // 等主进程回推新状态重画
      }
    }
    render();
    return;
  }
  dragCandidate = null;
});

function render() {
  // 改名进行中且输入框已在页面上：跳过重渲染（state 变量本身已更新，
  // 编辑结束时再用最新状态整体重画）。刚进入编辑态的第一画没有输入框，
  // 要放行去画它；被改名的组若已不存在则直接退出编辑态。
  if (editingGroupId) {
    const stillThere = state.groups.some((g) => g.id === editingGroupId);
    if (stillThere && grouplist.querySelector('.gname-edit')) return;
    if (!stillThere) editingGroupId = null;
  }
  // 拖动进行中同样不重渲染（被拖的组元素带着位移样式，重画会把它打回原位）
  if (dragging) {
    if (state.groups.some((g) => g.id === dragging.id)) return;
    dragging = null;
    dragCandidate = null;
  }
  // 左侧组列：每组一行（色标+组名+关组），点击切换组
  grouplist.innerHTML = '';
  for (const g of state.groups) {
    const gEl = document.createElement('div');
    gEl.className = 'group' + (g.id === state.activeGroupId ? ' active' : '') + (g.hibernated ? ' hibernated' : '');
    gEl.dataset.groupId = g.id;
    gEl.title = g.name ? `${g.name}（点击切换到该组，双击改名，按住可拖动换位）` : '切换到该组（双击改名，按住可拖动换位）';
    gEl.style.borderLeftColor = g.color;

    const mark = document.createElement('span');
    mark.className = 'gmark';
    mark.textContent = g.label;
    mark.style.background = g.color;
    gEl.appendChild(mark);

    if (editingGroupId === g.id) {
      const input = document.createElement('input');
      input.className = 'gname-edit';
      input.value = g.name || '';
      input.placeholder = '组名';
      input.maxLength = 24;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finishEditGroupName(true, g.id, input.value);
        else if (e.key === 'Escape') finishEditGroupName(false, g.id);
        e.stopPropagation();
      });
      input.addEventListener('blur', () => finishEditGroupName(true, g.id, input.value));
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('pointerdown', (e) => e.stopPropagation());
      gEl.appendChild(input);
    } else {
      const nameEl = document.createElement('span');
      nameEl.className = 'gname';
      nameEl.textContent = g.name || '未命名组';
      gEl.appendChild(nameEl);
      const cnt = document.createElement('span');
      cnt.className = 'gcount';
      cnt.textContent = g.tabs.length;
      cnt.title = `${g.tabs.length} 个标签`;
      gEl.appendChild(cnt);
    }

    const gclose = document.createElement('button');
    gclose.className = 'gclose';
    gclose.textContent = '×';
    gclose.title = '关闭该组（可在「已关闭的组」里重新打开）';
    gclose.addEventListener('click', (e) => { e.stopPropagation(); window.tabsApi.closeGroup(g.id); });
    gclose.addEventListener('pointerdown', (e) => e.stopPropagation());
    gEl.appendChild(gclose);

    gEl.addEventListener('click', () => {
      if (Date.now() < suppressMarkClickUntil) return; // 刚才是拖动，不是点击
      window.tabsApi.activateGroup(g.id);
    });
    gEl.addEventListener('pointerdown', (e) => beginGroupDrag(e, g.id, gEl));
    gEl.addEventListener('dblclick', () => startEditGroupName(g.id));
    gEl.addEventListener('contextmenu', (e) => { e.preventDefault(); window.tabsApi.groupContextMenu(g.id); });
    // 悬停预热：鼠标落到组标签上就通知主进程后台唤醒该组
    gEl.addEventListener('mouseenter', () => window.tabsApi.prewarmGroup(g.id));
    grouplist.appendChild(gEl);
  }

  const ng = document.createElement('button');
  ng.id = 'newgroup';
  ng.textContent = '+ 新建组';
  ng.title = state.groups.length >= state.maxGroups ? `最多 ${state.maxGroups} 个组` : '新建标签组（默认带 1 个空白标签）';
  ng.disabled = state.groups.length >= state.maxGroups;
  ng.addEventListener('click', () => window.tabsApi.newGroup());
  grouplist.appendChild(ng);

  // 顶部标签行：只显示当前组的标签
  tabrow.innerHTML = '';
  const activeGroup = state.groups.find((g) => g.id === state.activeGroupId) || state.groups[0];
  if (activeGroup) {
    for (const t of activeGroup.tabs) {
      const el = document.createElement('div');
      el.className = 'tab' + (t.id === state.activeTabId ? ' active' : '');
      el.title = t.url || '';
      el.style.borderTopColor = activeGroup.color;
      const dot = document.createElement('span');
      dot.className = 'dot' + (t.loading ? ' loading' : '');
      const title = document.createElement('span');
      title.className = 'title';
      title.textContent = t.title || '新标签页';
      const close = document.createElement('button');
      close.className = 'close';
      close.textContent = '×';
      close.title = '关闭标签（该组会话数据保留）';
      close.addEventListener('click', (e) => { e.stopPropagation(); window.tabsApi.closeTab(t.id); });
      el.appendChild(dot);
      el.appendChild(title);
      el.appendChild(close);
      el.addEventListener('click', () => window.tabsApi.activateTab(t.id));
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); window.tabsApi.tabContextMenu(t.id); });
      tabrow.appendChild(el);
    }
    const add = document.createElement('button');
    add.className = 'gadd';
    add.textContent = '+';
    add.title = '在本组新建标签';
    add.addEventListener('click', () => window.tabsApi.newTabInGroup(activeGroup.id));
    tabrow.appendChild(add);
  }

  const active = findActiveTab();
  backBtn.disabled = !active || !active.canGoBack;
  fwdBtn.disabled = !active || !active.canGoForward;
  reloadBtn.disabled = !active;
  if (active && !urlEditing && document.activeElement !== urlInput) {
    urlInput.value = active.url || '';
  }
  renderClosedPanel();
}

/* ------------------------------------------------------------------ */
/* 已关闭的组面板（1.1.7）：关组进名单，面板里可重新打开、改名、     */
/* 彻底删除。面板在标签栏视图内展开，高度由渲染进程量好上报给主     */
/* 进程，主进程把标签栏视图撑高、内容视图顺势下移。                 */
/* ------------------------------------------------------------------ */
function fmtClosedAt(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === new Date().toDateString()) return '今天 ' + hm;
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
}

function reportPanelHeight() {
  requestAnimationFrame(() => {
    window.tabsApi.setPanelHeight(0); // 面板在左栏内展开，不再撑高顶部
  });
}

function finishEditClosedName(commit, id, value) {
  if (editingClosedId !== id) return;
  editingClosedId = null;
  if (commit) window.tabsApi.renameClosedGroup(id, value); // 主进程回推新状态触发重渲染
  else renderClosedPanel();
}

function renderClosedPanel() {
  closedPanel.hidden = !closedPanelOpen;
  closedBtn.classList.toggle('open', closedPanelOpen);
  const list = state.closedGroups || [];
  closedBtn.textContent = list.length > 0 ? `已关闭的组（${list.length}）` : '已关闭的组';
  if (!closedPanelOpen) { reportPanelHeight(); return; }
  // 面板里改名进行中且输入框已在页面上：跳过重建，别把输入冲掉
  if (editingClosedId && closedList.querySelector('.cp-name-edit')) { reportPanelHeight(); return; }
  if (editingClosedId && !list.some((e) => e.id === editingClosedId)) editingClosedId = null;
  cpHint.textContent = closedHint || '';
  closedList.innerHTML = '';
  if (list.length === 0) {
    const d = document.createElement('div');
    d.className = 'cp-empty';
    d.textContent = '没有已关闭的组。关掉的组会进到这里，可以随时重新打开。';
    closedList.appendChild(d);
  }
  for (const e of list) {
    const row = document.createElement('div');
    row.className = 'cp-row';
    if (editingClosedId === e.id) {
      const input = document.createElement('input');
      input.className = 'cp-name-edit';
      input.value = e.name || '';
      input.placeholder = '组名';
      input.maxLength = 24;
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') finishEditClosedName(true, e.id, input.value);
        else if (ev.key === 'Escape') finishEditClosedName(false, e.id);
        ev.stopPropagation();
      });
      input.addEventListener('blur', () => finishEditClosedName(true, e.id, input.value));
      row.appendChild(input);
    } else {
      const nm = document.createElement('span');
      nm.className = 'cp-name';
      nm.textContent = e.name || '未命名组';
      row.appendChild(nm);
    }
    const meta = document.createElement('span');
    meta.className = 'cp-meta';
    meta.textContent = `${e.tabs.length} 个标签 · 关闭于 ${fmtClosedAt(e.closedAt)}`;
    meta.title = e.tabs.map((t) => t.title).filter(Boolean).join('、');
    row.appendChild(meta);
    const openBtn = document.createElement('button');
    openBtn.className = 'cp-btn';
    openBtn.textContent = '重新打开';
    openBtn.addEventListener('click', async () => {
      const r = await window.tabsApi.reopenClosedGroup(e.id);
      if (r && !r.ok) {
        closedHint = r.reason === 'full'
          ? `组已满（最多 ${state.maxGroups} 个），先关掉一个组再恢复`
          : '恢复失败，该组可能已被处理';
        renderClosedPanel();
      } else {
        closedHint = '';
      }
    });
    row.appendChild(openBtn);
    const renBtn = document.createElement('button');
    renBtn.className = 'cp-btn';
    renBtn.textContent = '改名';
    renBtn.addEventListener('click', () => {
      editingClosedId = e.id;
      renderClosedPanel();
      const i = closedList.querySelector('.cp-name-edit');
      if (i) { i.focus(); i.select(); }
    });
    row.appendChild(renBtn);
    const delBtn = document.createElement('button');
    delBtn.className = 'cp-btn danger';
    delBtn.textContent = '删除';
    delBtn.title = '彻底删除：连登录数据一起清除，无法恢复（会先弹确认）';
    delBtn.addEventListener('click', async () => { await window.tabsApi.deleteClosedGroup(e.id); });
    row.appendChild(delBtn);
    closedList.appendChild(row);
  }
  reportPanelHeight();
}

function setClosedPanel(open) {
  closedPanelOpen = open;
  if (!open) { editingClosedId = null; closedHint = ''; }
  renderClosedPanel();
}

closedBtn.addEventListener('click', () => setClosedPanel(!closedPanelOpen));
cpClose.addEventListener('click', () => setClosedPanel(false));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && closedPanelOpen && !editingClosedId) setClosedPanel(false);
});

const DEFAULT_FONT_STACK = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
function applyUiSettings(ui) {
  // 界面字体/间距（1.4.2）：主进程下发，写 CSS 变量即时生效
  if (!ui || typeof ui !== 'object') return;
  const root = document.documentElement.style;
  for (const k of ['menu', 'sidebar', 'tab']) {
    const f = ui.fonts && ui.fonts[k];
    if (!f) continue;
    const fam = String(f.family || '').replace(/["\\]/g, '').trim();
    root.setProperty('--' + k + '-font', fam ? '"' + fam + '", ' + DEFAULT_FONT_STACK : DEFAULT_FONT_STACK);
    if (Number.isFinite(Number(f.size))) root.setProperty('--' + k + '-size', Number(f.size) + 'px');
  }
  if (Number.isFinite(Number(ui.sidebarGap))) root.setProperty('--sidebar-gap', Number(ui.sidebarGap) + 'px');
}

window.tabsApi.onState((s) => {
  state = s;
  applyUiSettings(s.ui);
  // 左栏宽度以主进程持久化值为准；拖动中不回写，避免和指针打架
  if (!resizingSidebar && typeof s.sidebarWidth === 'number') {
    sidebar.style.width = s.sidebarWidth + 'px';
  }
  render();
});
window.tabsApi.onFocusUrl(() => { urlInput.focus(); urlInput.select(); });
window.tabsApi.onEditGroupName((id) => startEditGroupName(id));

backBtn.addEventListener('click', () => state.activeTabId && window.tabsApi.back(state.activeTabId));
fwdBtn.addEventListener('click', () => state.activeTabId && window.tabsApi.forward(state.activeTabId));
reloadBtn.addEventListener('click', () => state.activeTabId && window.tabsApi.reload(state.activeTabId));

// 地址栏右键：走专门的 IPC 让主进程弹编辑菜单（剪切/复制/粘贴/全选）。
// 不能给标签栏 webContents 挂通用 context-menu 处理——那会和标签、
// 组标志自己的右键菜单重复触发。
urlInput.addEventListener('contextmenu', (e) => { e.preventDefault(); window.tabsApi.urlContextMenu(); });

urlInput.addEventListener('focus', () => { urlEditing = true; });
urlInput.addEventListener('blur', () => { urlEditing = false; render(); });
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && state.activeTabId) {
    window.tabsApi.navigate(state.activeTabId, urlInput.value);
    urlInput.blur();
  } else if (e.key === 'Escape') {
    urlEditing = false;
    urlInput.blur();
    render();
  }
});

/* ------------------------------------------------------------------ */
/* 自绘菜单栏（1.4.1）：Windows/Linux 原生菜单字号太小且不可控，     */
/* 改 HTML 菜单（15px）；macOS 用系统菜单栏，这里不显示。菜单项与    */
/* 原原生菜单一一对应，动作经 IPC 回主进程执行。点菜单时              */
/* preventDefault 保住地址栏等输入框的焦点与选区，编辑类才有效。    */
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
let openMenu = null; // { btn, dd }

// notify=false 用于菜单间直接切换：不通知主进程恢复网页视图，
// 避免切换瞬间网页闪现盖住新菜单（1.4.8）。
function closeMenu(notify = true) {
  if (!openMenu) return;
  openMenu.btn.classList.remove('open');
  openMenu.dd.hidden = true;
  openMenu = null;
  if (notify) window.tabsApi.menuOverlay(false);
}

for (const menu of MENUS) {
  const btn = document.createElement('button');
  btn.className = 'menubtn';
  btn.textContent = menu.label;
  const dd = document.createElement('div');
  dd.className = 'dropdown';
  dd.hidden = true;
  for (const item of menu.items) {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'ddsep';
      dd.appendChild(sep);
      continue;
    }
    const el = document.createElement('button');
    el.className = 'dditem';
    const name = document.createElement('span');
    name.textContent = item.label;
    el.appendChild(name);
    if (item.accel) {
      const acc = document.createElement('span');
      acc.className = 'accel';
      acc.textContent = item.accel;
      el.appendChild(acc);
    }
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('click', () => { closeMenu(); window.tabsApi.menuAction(item.action); });
    dd.appendChild(el);
  }
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    if (openMenu && openMenu.btn === btn) { closeMenu(); return; }
    closeMenu(false);
    dd.style.left = btn.offsetLeft + 'px';
    dd.hidden = false;
    btn.classList.add('open');
    openMenu = { btn, dd };
    // 内容视图层级高于标签栏：通知主进程临时隐藏当前网页，防下拉被盖（1.4.8）
    window.tabsApi.menuOverlay(true);
  });
  // 菜单已打开时滑过其他菜单名直接切换（与原生菜单一致）
  btn.addEventListener('mouseenter', () => {
    if (openMenu && openMenu.btn !== btn) btn.click();
  });
  menubar.appendChild(btn);
  menubar.appendChild(dd);
}
document.addEventListener('mousedown', (e) => {
  if (openMenu && !menubar.contains(e.target)) closeMenu();
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
window.addEventListener('blur', () => closeMenu()); // 失焦关菜单并恢复网页显示（1.4.8）

/* ------------------------------------------------------------------ */
/* 左栏拖宽（1.4.1）：拖右边缘手柄，110-320px；拖动中本地改宽并     */
/* IPC 通知主进程 relayout 内容视图，主进程防抖落盘持久化。          */
/* ------------------------------------------------------------------ */
let resizingSidebar = false;
splitter.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  resizingSidebar = true;
  splitter.classList.add('dragging');
  document.body.classList.add('resizing');
  splitter.setPointerCapture(e.pointerId);
});
splitter.addEventListener('pointermove', (e) => {
  if (!resizingSidebar) return;
  const w = Math.max(110, Math.min(320, Math.round(e.clientX)));
  sidebar.style.width = w + 'px';
  window.tabsApi.setSidebarWidth(w);
});
function endSidebarResize() {
  if (!resizingSidebar) return;
  resizingSidebar = false;
  splitter.classList.remove('dragging');
  document.body.classList.remove('resizing');
  window.tabsApi.setSidebarWidth(sidebar.offsetWidth); // 终值再报一次确保落盘
}
splitter.addEventListener('pointerup', endSidebarResize);
splitter.addEventListener('pointercancel', endSidebarResize);

window.tabsApi.requestState();
