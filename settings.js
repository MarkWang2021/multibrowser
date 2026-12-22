'use strict';
// 设置窗口逻辑：代理与分级休眠是两个独立菜单入口，窗口只显示
// 被打开的那一节；窗口已开着时从另一菜单进来，主进程发
// settings:section 切换显示。
const secProxyEl = document.getElementById('secProxy');
const secHibEl = document.getElementById('secHib');
const secUiEl = document.getElementById('secUi');
const pageTitleEl = document.getElementById('pageTitle');
function applySection(s) {
  const sec = ['hibernation', 'appearance'].includes(s) ? s : 'proxy';
  secProxyEl.style.display = sec === 'proxy' ? '' : 'none';
  secHibEl.style.display = sec === 'hibernation' ? '' : 'none';
  secUiEl.style.display = sec === 'appearance' ? '' : 'none';
  const t = sec === 'hibernation' ? '休眠设置' : sec === 'appearance' ? '界面设置' : '代理设置';
  pageTitleEl.textContent = t;
  document.title = t;
}
applySection(new URLSearchParams(location.search).get('section'));
if (window.settingsApi) window.settingsApi.onSection(applySection);

const errorEl = document.getElementById('error');
const manualGroup = document.getElementById('manualGroup');
const bypassGroup = document.getElementById('bypassGroup');

function currentMode() {
  const checked = document.querySelector('input[name="mode"]:checked');
  return checked ? checked.value : 'direct';
}

function refreshDisabled() {
  const manual = currentMode() === 'manual';
  for (const el of manualGroup.querySelectorAll('input, select')) el.disabled = !manual;
  for (const el of bypassGroup.querySelectorAll('textarea')) el.disabled = !manual;
}

function showError(msg) {
  errorEl.textContent = msg;
  errorEl.style.display = msg ? 'block' : 'none';
}

document.querySelectorAll('input[name="mode"]').forEach((r) => {
  r.addEventListener('change', refreshDisabled);
});

document.getElementById('cancel').addEventListener('click', () => window.proxyApi.close());
document.getElementById('save').addEventListener('click', async () => {
  showError('');
  const settings = {
    mode: currentMode(),
    type: document.getElementById('type').value,
    host: document.getElementById('host').value,
    port: document.getElementById('port').value,
    bypass: document.getElementById('bypass').value,
  };
  const res = await window.proxyApi.set(settings);
  if (!res.ok) { showError(res.error || '保存失败'); return; }
  window.proxyApi.close();
});

window.proxyApi.get().then((s) => {
  const mode = s && s.mode ? s.mode : 'direct';
  const radio = document.querySelector(`input[name="mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  document.getElementById('type').value = s && s.type === 'socks5' ? 'socks5' : 'http';
  document.getElementById('host').value = (s && s.host) || '';
  document.getElementById('port').value = (s && s.port) || '';
  document.getElementById('bypass').value = (s && s.bypass) || '';
  refreshDisabled();
});

/* ------------------------------------------------------------------ */
/* 分级休眠一节：独立保存，总开关未勾选时其余三项置灰（仅 UI）      */
/* ------------------------------------------------------------------ */
const hibEnabledEl = document.getElementById('hibEnabled');
const hibHotGroupsEl = document.getElementById('hibHotGroups');
const hibIdleMinutesEl = document.getElementById('hibIdleMinutes');
const hibPrewarmEl = document.getElementById('hibPrewarm');
const hibErrorEl = document.getElementById('hibError');
const hibStatusEl = document.getElementById('hibStatus');

function refreshHibDisabled() {
  const on = hibEnabledEl.checked;
  for (const el of document.querySelectorAll('#hibOptions input')) el.disabled = !on;
}

function showHibError(msg) {
  hibErrorEl.textContent = msg;
  hibErrorEl.style.display = msg ? 'block' : 'none';
}

function showHibStatus(msg) {
  hibStatusEl.textContent = msg;
  hibStatusEl.style.display = msg ? 'block' : 'none';
}

hibEnabledEl.addEventListener('change', refreshHibDisabled);

document.getElementById('hibCancel').addEventListener('click', () => window.proxyApi.close());

document.getElementById('hibSave').addEventListener('click', async () => {
  showHibError('');
  showHibStatus('');
  const settings = {
    enabled: hibEnabledEl.checked,
    hotGroups: Number(hibHotGroupsEl.value),
    idleMinutes: Number(hibIdleMinutesEl.value),
    prewarm: hibPrewarmEl.checked,
  };
  const res = await window.hibernationApi.set(settings);
  if (!res.ok) { showHibError(res.error || '保存失败'); return; }
  showHibStatus('已保存，立即生效。');
});

window.hibernationApi.get().then((s) => {
  hibEnabledEl.checked = !s || s.enabled !== false;
  hibHotGroupsEl.value = s && s.hotGroups !== undefined ? s.hotGroups : 3;
  hibIdleMinutesEl.value = s && s.idleMinutes !== undefined ? s.idleMinutes : 10;
  hibPrewarmEl.checked = !s || s.prewarm !== false;
  refreshHibDisabled();
});

/* ------------------------------------------------------------------ */
/* 界面设置一节（1.4.2）：菜单栏/左侧栏/Tab 页字体+字号、左栏间距， */
/* 改动即时经 ui:set 广播到标签栏生效并落盘，无保存按钮。            */
/* ------------------------------------------------------------------ */
const FONT_OPTIONS = [
  ['', '系统默认'],
  ['Microsoft YaHei', '微软雅黑'],
  ['DengXian', '等线'],
  ['SimHei', '黑体'],
  ['SimSun', '宋体'],
  ['KaiTi', '楷体'],
  ['PingFang SC', '苹方 (macOS)'],
  ['Segoe UI', 'Segoe UI'],
  ['Arial', 'Arial'],
  ['Consolas', 'Consolas'],
  ['__custom', '自定义…'],
];
const UI_ROWS = [
  ['menu', '菜单栏字体', '菜单名与下拉项（下拉比菜单名小 1 号）'],
  ['sidebar', '左侧栏字体', '组名与色标数字（标签计数等小字随之派生）'],
  ['tab', 'Tab 页字体', '标签标题与地址栏（地址栏比标签大 1 号）'],
];
const uiState = { fonts: { menu: { family: '', size: 12 }, sidebar: { family: '', size: 12 }, tab: { family: '', size: 12 } }, sidebarGap: 4 };
const uiRowEls = {};
let uiSendTimer = null;
function sendUi() {
  if (uiSendTimer) clearTimeout(uiSendTimer);
  uiSendTimer = setTimeout(() => { if (window.uiApi) window.uiApi.set(uiState); }, 120);
}
function buildUiRows() {
  const host = document.getElementById('uiRows');
  for (const [key, label, hint] of UI_ROWS) {
    const group = document.createElement('div');
    group.className = 'group';
    const lab = document.createElement('label');
    lab.textContent = label;
    group.appendChild(lab);
    const row = document.createElement('div');
    row.className = 'fontrow';
    const sel = document.createElement('select');
    for (const [val, text] of FONT_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = val; opt.textContent = text;
      sel.appendChild(opt);
    }
    const custom = document.createElement('input');
    custom.type = 'text';
    custom.placeholder = '输入字体名，如 Source Han Sans';
    custom.style.display = 'none';
    const range = document.createElement('input');
    range.type = 'range'; range.min = '10'; range.max = '22'; range.step = '1';
    const num = document.createElement('input');
    num.type = 'number'; num.min = '10'; num.max = '22'; num.step = '1';
    const unit = document.createElement('span');
    unit.className = 'unit'; unit.textContent = 'px';
    row.append(sel, custom, range, num, unit);
    group.appendChild(row);
    const hintEl = document.createElement('div');
    hintEl.className = 'hint';
    hintEl.textContent = hint + (key === 'menu' && window.uiApi && window.uiApi.platform === 'darwin'
      ? '；macOS 菜单栏为系统原生，此项仅 Windows 自绘菜单生效。' : '');
    group.appendChild(hintEl);
    host.appendChild(group);
    uiRowEls[key] = { sel, custom, range, num };
    sel.addEventListener('change', () => {
      custom.style.display = sel.value === '__custom' ? '' : 'none';
      uiState.fonts[key].family = sel.value === '__custom' ? custom.value.trim() : sel.value;
      sendUi();
    });
    custom.addEventListener('input', () => { uiState.fonts[key].family = custom.value.trim(); sendUi(); });
    const onSize = (v) => {
      const size = Math.max(10, Math.min(22, Math.round(Number(v) || uiState.fonts[key].size)));
      uiState.fonts[key].size = size;
      range.value = size; num.value = size;
      sendUi();
    };
    range.addEventListener('input', () => onSize(range.value));
    num.addEventListener('change', () => onSize(num.value));
  }
}
buildUiRows();
const uiGapRange = document.getElementById('uiGapRange');
const uiGapNum = document.getElementById('uiGapNum');
function onGap(v) {
  const gap = Math.max(0, Math.min(16, Math.round(Number(v) || 0)));
  uiState.sidebarGap = gap;
  uiGapRange.value = gap; uiGapNum.value = gap;
  sendUi();
}
uiGapRange.addEventListener('input', () => onGap(uiGapRange.value));
uiGapNum.addEventListener('change', () => onGap(uiGapNum.value));
document.getElementById('uiClose').addEventListener('click', () => window.proxyApi.close());
if (window.uiApi) window.uiApi.get().then((s) => {
  if (s && typeof s === 'object') {
    for (const [key] of UI_ROWS) {
      if (s.fonts && s.fonts[key]) uiState.fonts[key] = { family: s.fonts[key].family || '', size: s.fonts[key].size };
    }
    if (Number.isFinite(Number(s.sidebarGap))) uiState.sidebarGap = Number(s.sidebarGap);
  }
  for (const [key] of UI_ROWS) {
    const els = uiRowEls[key];
    const fam = uiState.fonts[key].family;
    const known = FONT_OPTIONS.some(([v]) => v === fam);
    els.sel.value = known ? fam : '__custom';
    els.custom.style.display = known ? 'none' : '';
    els.custom.value = known ? '' : fam;
    els.range.value = uiState.fonts[key].size;
    els.num.value = uiState.fonts[key].size;
  }
  uiGapRange.value = uiState.sidebarGap;
  uiGapNum.value = uiState.sidebarGap;
});
