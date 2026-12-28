'use strict';
/* 独立原生菜单窗口渲染（1.4.10）：主进程下发菜单项与界面字体设置，
   渲染后上报实际尺寸，主进程据此定位（多屏/DPI 由 Electron DIP 坐标处理）。
   点选回传 action，Esc 关闭；失焦关闭由主进程监听窗口 blur。 */
const menuEl = document.getElementById('menu');
const wrapEl = document.getElementById('wrap');
const DEFAULT_FONT_STACK = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

window.menuApi.onShow((data) => {
  const f = data && data.ui && data.ui.fonts && data.ui.fonts.menu;
  if (f) {
    const fam = String(f.family || '').replace(/["\\]/g, '').trim();
    document.documentElement.style.setProperty('--menu-font', fam ? '"' + fam + '", ' + DEFAULT_FONT_STACK : DEFAULT_FONT_STACK);
    if (Number.isFinite(Number(f.size))) document.documentElement.style.setProperty('--menu-size', Number(f.size) + 'px');
  }
  menuEl.innerHTML = '';
  for (const item of (data && data.items) || []) {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'ddsep';
      menuEl.appendChild(sep);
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
    el.addEventListener('click', () => window.menuApi.pick(item.action));
    menuEl.appendChild(el);
  }
  // 同步上报尺寸，不能用 requestAnimationFrame：菜单窗 hide 后页面
  // visibilityState=hidden，rAF 回调被暂停永不触发，尺寸不上报、
  // 窗口永不显示（1.4.10 实测：首次打开正常，失焦关闭后再点菜单
  // 无反应）。offsetWidth 读取会强制同步布局，此刻尺寸已是终值。
  window.menuApi.reportSize(wrapEl.offsetWidth, wrapEl.offsetHeight);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.menuApi.close();
});
