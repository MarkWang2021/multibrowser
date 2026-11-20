'use strict';
// 代理设置窗口逻辑：读配置、填表、保存。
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
