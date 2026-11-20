'use strict';
// 代理配置的纯函数模块（不依赖 Electron，可用普通 node 直接测试）。
// 设置结构：
//   { mode: 'direct' | 'system' | 'manual',
//     type: 'http' | 'socks5', host: string, port: string,
//     bypass: string }   // 白名单原文，每行/逗号分隔一个规则

function defaultSettings() {
  return { mode: 'direct', type: 'http', host: '', port: '', bypass: '' };
}

function validateProxySettings(s) {
  if (!s || typeof s !== 'object') return '配置无效';
  if (s.mode === 'manual') {
    if (!s.host || !String(s.host).trim()) return '手动代理需要填写主机地址';
    const port = Number(s.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口必须是 1-65535 的整数';
    if (s.type !== 'http' && s.type !== 'socks5') return '代理类型只能是 HTTP 或 SOCKS5';
  }
  return null;
}

// 把白名单文本归一化为 Chromium 的 proxyBypassRules 格式（逗号分隔）。
function normalizeBypass(bypass) {
  return String(bypass || '')
    .split(/[\n,;]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .join(',');
}

// 转成 Electron session.setProxy() 接受的配置。
function buildProxyConfig(s) {
  if (!s || s.mode === 'direct') return { mode: 'direct' };
  if (s.mode === 'system') return { mode: 'system' };
  const host = String(s.host).trim();
  const port = Number(s.port);
  const proxyRules = s.type === 'socks5'
    ? `socks5=${host}:${port}`
    : `http=${host}:${port};https=${host}:${port}`;
  const cfg = { mode: 'fixed_servers', proxyRules };
  const bypass = normalizeBypass(s.bypass);
  if (bypass) cfg.proxyBypassRules = bypass;
  return cfg;
}

// 给界面看的简短标签。
function proxyLabel(s) {
  if (!s || s.mode === 'direct') return '直连';
  if (s.mode === 'system') return '系统代理';
  const scheme = s.type === 'socks5' ? 'socks5' : 'http';
  return `手动：${scheme}://${s.host}:${s.port}`;
}

module.exports = { defaultSettings, validateProxySettings, normalizeBypass, buildProxyConfig, proxyLabel };
