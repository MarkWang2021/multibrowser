'use strict';
// 导出备份选择窗口逻辑：列出全部组（活着的 + 已关闭的）供勾选，
// 默认全选；确认后把所选组的引用交给主进程采集并写文件。
const listEl = document.getElementById('list');
const countEl = document.getElementById('count');
const statusEl = document.getElementById('status');
const exportBtn = document.getElementById('doExport');
const cancelBtn = document.getElementById('cancel');
const selAllBtn = document.getElementById('selAll');
const selNoneBtn = document.getElementById('selNone');
const optCookies = document.getElementById('optCookies');
const optLocalStorage = document.getElementById('optLocalStorage');

function showStatus(msg, kind) {
  statusEl.textContent = msg || '';
  statusEl.className = kind || '';
  statusEl.style.display = msg ? 'block' : 'none';
}

function checkboxes() {
  return [...listEl.querySelectorAll('input[type="checkbox"][data-ref]')];
}

function refreshCount() {
  const all = checkboxes();
  const picked = all.filter((c) => c.checked).length;
  countEl.textContent = all.length ? `已选 ${picked} / ${all.length} 组` : '';
}

function setAll(on) {
  for (const c of checkboxes()) c.checked = on;
  refreshCount();
}

selAllBtn.addEventListener('click', () => setAll(true));
selNoneBtn.addEventListener('click', () => setAll(false));
cancelBtn.addEventListener('click', () => window.backupApi.close());

function setBusy(busy) {
  exportBtn.disabled = busy;
  cancelBtn.disabled = busy;
  selAllBtn.disabled = busy;
  selNoneBtn.disabled = busy;
  optCookies.disabled = busy;
  optLocalStorage.disabled = busy;
  for (const c of checkboxes()) c.disabled = busy;
}

exportBtn.addEventListener('click', async () => {
  const refs = checkboxes().filter((c) => c.checked).map((c) => c.dataset.ref);
  if (refs.length === 0) { showStatus('请至少选择一个组。', 'error'); return; }
  if (!optCookies.checked && !optLocalStorage.checked) {
    showStatus('请至少勾选一项导出内容（Cookie 或 localStorage）。', 'error');
    return;
  }
  showStatus(optLocalStorage.checked
    ? '正在采集所选组并导出（localStorage 需要逐站打开，组多时会慢一些）…'
    : '正在采集所选组并导出…', 'info');
  setBusy(true);
  let res;
  try {
    res = await window.backupApi.exportSelected(refs, {
      cookies: optCookies.checked,
      localStorage: optLocalStorage.checked,
    });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  if (res && res.ok) { window.backupApi.close(); return; }
  setBusy(false);
  if (res && res.canceled) { showStatus('已取消导出。', 'info'); return; }
  showStatus((res && res.error) || '导出失败，请重试。', 'error');
});

window.backupApi.list().then((items) => {
  listEl.innerHTML = '';
  if (!items || items.length === 0) {
    listEl.innerHTML = '<div class="empty">没有可导出的组。</div>';
    return;
  }
  for (const it of items) {
    const label = document.createElement('label');
    label.className = 'row-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.ref = it.ref;
    cb.addEventListener('change', refreshCount);
    const name = document.createElement('span');
    name.className = 'gname';
    name.textContent = it.name || '未命名组';
    label.append(cb, name);
    if (it.closed) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '已关闭';
      label.append(badge);
    }
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${it.tabCount} 个标签`;
    label.append(meta);
    listEl.append(label);
  }
  refreshCount();
}).catch(() => {
  listEl.innerHTML = '<div class="empty">读取组列表失败。</div>';
});
