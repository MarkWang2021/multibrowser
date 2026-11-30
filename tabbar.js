'use strict';
// 标签栏渲染逻辑：只负责展示主进程发来的状态，并把点击/回车发回去。
// 状态结构：{ activeTabId, activeGroupId, maxGroups, proxyLabel,
//             groups: [{ id, label, color, name, hibernated, activeTabId, tabs: [...] }] }
const tabrow = document.getElementById('tabrow');
const urlInput = document.getElementById('url');
const backBtn = document.getElementById('back');
const fwdBtn = document.getElementById('forward');
const reloadBtn = document.getElementById('reload');
const badge = document.getElementById('badge');
const closedBtn = document.getElementById('closedbtn');
const closedPanel = document.getElementById('closedpanel');
const closedList = document.getElementById('closedlist');
const cpHint = document.getElementById('cphint');
const cpClose = document.getElementById('cpclose');

let state = { activeTabId: null, activeGroupId: null, maxGroups: 10, groups: [], closedGroups: [] };
let closedPanelOpen = false; // 「已关闭的组」面板是否展开
let editingClosedId = null; // 正在面板里改名的已关闭组；改名期间暂停面板重渲染
let closedHint = ''; // 面板内的临时提示（如组已满无法恢复）
let urlEditing = false; // 地址栏正在被用户编辑时，不被状态刷新打断
let editingGroupId = null; // 正在就地改名的组；改名期间暂停重渲染，避免输入框被状态刷新冲掉
let dragCandidate = null; // 按下组标志/组名但还没拖出门槛：{ id, el, startX }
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
  const input = tabrow.querySelector('.gname-edit');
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
  dragCandidate = { id, el, startX: e.clientX };
}

function groupEls() {
  return [...tabrow.querySelectorAll('.group')];
}

// 按指针横坐标算落点下标（在「去掉被拖组之后」的序列里的插入位置）。
function dragTargetIndex(pointerX) {
  const others = groupEls().filter((el) => el.dataset.groupId !== dragging.id);
  for (let i = 0; i < others.length; i++) {
    const r = others[i].getBoundingClientRect();
    if (pointerX < r.left + r.width / 2) return i;
  }
  return others.length;
}

function paintDragIndicator(targetIndex) {
  const others = groupEls().filter((el) => el.dataset.groupId !== dragging.id);
  for (const el of others) el.classList.remove('drag-over-left', 'drag-over-right');
  if (others.length === 0) return;
  if (targetIndex >= others.length) {
    others[others.length - 1].classList.add('drag-over-right');
  } else {
    others[targetIndex].classList.add('drag-over-left');
  }
}

window.addEventListener('pointermove', (e) => {
  if (!dragCandidate && !dragging) return;
  if (!dragging && dragCandidate) {
    if (Math.abs(e.clientX - dragCandidate.startX) < DRAG_THRESHOLD) return;
    dragging = { id: dragCandidate.id, el: dragCandidate.el, targetIndex: null };
    dragging.el.classList.add('dragging');
  }
  if (dragging) {
    const dx = e.clientX - dragCandidate.startX;
    dragging.el.style.transform = `translateX(${dx}px)`;
    dragging.targetIndex = dragTargetIndex(e.clientX);
    paintDragIndicator(dragging.targetIndex);
    // 拖到标签行左右边缘时自动横向滚动
    const rowRect = tabrow.getBoundingClientRect();
    if (e.clientX < rowRect.left + 40) tabrow.scrollLeft -= 10;
    else if (e.clientX > rowRect.right - 40) tabrow.scrollLeft += 10;
  }
});

window.addEventListener('pointerup', () => {
  if (dragging) {
    const { id, el, targetIndex } = dragging;
    el.classList.remove('dragging');
    el.style.transform = '';
    for (const other of groupEls()) other.classList.remove('drag-over-left', 'drag-over-right');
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
    if (stillThere && tabrow.querySelector('.gname-edit')) return;
    if (!stillThere) editingGroupId = null;
  }
  // 拖动进行中同样不重渲染（被拖的组元素带着位移样式，重画会把它打回原位）
  if (dragging) {
    if (state.groups.some((g) => g.id === dragging.id)) return;
    dragging = null;
    dragCandidate = null;
  }
  tabrow.innerHTML = '';
  for (const g of state.groups) {
    const gEl = document.createElement('div');
    gEl.className = 'group';
    gEl.dataset.groupId = g.id;

    const mark = document.createElement('button');
    mark.className = 'gmark' + (g.id === state.activeGroupId ? ' active' : '') + (g.hibernated ? ' hibernated' : '');
    mark.textContent = g.label;
    mark.style.background = g.color;
    mark.title = g.name ? `${g.name}（点击切换到该组，双击改名，按住可拖动换位）` : '切换到该组（双击改名，按住可拖动换位）';
    mark.addEventListener('click', () => {
      if (Date.now() < suppressMarkClickUntil) return; // 刚才是拖动，不是点击
      window.tabsApi.activateGroup(g.id);
    });
    mark.addEventListener('pointerdown', (e) => beginGroupDrag(e, g.id, gEl));
    mark.addEventListener('dblclick', () => startEditGroupName(g.id));
    mark.addEventListener('contextmenu', (e) => { e.preventDefault(); window.tabsApi.groupContextMenu(g.id); });
    // 悬停预热（1.2.0）：鼠标落到组标志上就通知主进程后台唤醒该组，
    // 等真正点过去时页面多半已经加载好，切换不卡。
    mark.addEventListener('mouseenter', () => window.tabsApi.prewarmGroup(g.id));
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
      gEl.appendChild(input);
    } else if (g.name) {
      const nameEl = document.createElement('span');
      nameEl.className = 'gname';
      nameEl.textContent = g.name;
      nameEl.title = `${g.name}（双击改名，按住可拖动换位）`;
      nameEl.addEventListener('dblclick', () => startEditGroupName(g.id));
      nameEl.addEventListener('pointerdown', (e) => beginGroupDrag(e, g.id, gEl));
      gEl.appendChild(nameEl);
    }

    for (const t of g.tabs) {
      const el = document.createElement('div');
      el.className = 'tab' + (t.id === state.activeTabId ? ' active' : '');
      el.title = t.url || '';
      el.style.borderTopColor = g.color;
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
      gEl.appendChild(el);
    }

    const add = document.createElement('button');
    add.className = 'gadd';
    add.textContent = '+';
    add.title = '在本组新建标签';
    add.addEventListener('click', () => window.tabsApi.newTabInGroup(g.id));
    gEl.appendChild(add);

    const gclose = document.createElement('button');
    gclose.className = 'gclose';
    gclose.textContent = '×';
    gclose.title = '关闭该组（可在「已关闭的组」里重新打开）';
    gclose.addEventListener('click', (e) => { e.stopPropagation(); window.tabsApi.closeGroup(g.id); });
    gEl.appendChild(gclose);

    tabrow.appendChild(gEl);
  }

  const ng = document.createElement('button');
  ng.id = 'newgroup';
  ng.textContent = '+ 组';
  ng.title = state.groups.length >= state.maxGroups ? `最多 ${state.maxGroups} 个组` : '新建标签组（默认带 1 个空白标签）';
  ng.disabled = state.groups.length >= state.maxGroups;
  ng.addEventListener('click', () => window.tabsApi.newGroup());
  tabrow.appendChild(ng);

  const active = findActiveTab();
  backBtn.disabled = !active || !active.canGoBack;
  fwdBtn.disabled = !active || !active.canGoForward;
  reloadBtn.disabled = !active;
  badge.textContent = `${state.groups.length}/${state.maxGroups} 个组 · 组内共享会话 · 组间隔离 · 代理：${state.proxyLabel || '直连'}`;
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
    window.tabsApi.setPanelHeight(closedPanelOpen ? closedPanel.offsetHeight : 0);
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

window.tabsApi.onState((s) => { state = s; render(); });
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

window.tabsApi.requestState();
