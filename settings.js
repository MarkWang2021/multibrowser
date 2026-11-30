'use strict';
// 设置窗口逻辑：代理与分级休眠是两个独立菜单入口，窗口只显示
// 被打开的那一节；窗口已开着时从另一菜单进来，主进程发
// settings:section 切换显示。
const secProxyEl = document.getElementById('secProxy');
const secHibEl = document.getElementById('secHib');
const pageTitleEl = document.getElementById('pageTitle');
function applySection(s) {
  const hib = s === 'hibernation';
  secProxyEl.style.display = hib ? 'none' : '';
  secHibEl.style.display = hib ? '' : 'none';
  const t = hib ? '休眠设置' : '代理设置';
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
