'use strict';
/* 回归测试：macOS 关窗不退出、点 Dock 图标重新建窗后组数翻倍（1.1.9 修复）。
 * 原理：把 process.platform 伪装成 darwin 并拦住 app.quit，种一份
 * 2 组的 tabs.json 启动被测 main.js，销毁窗口后手动触发 activate
 * 重新建窗，最后读回 tabs.json 数有几个组：修复后应仍是 2，翻倍即失败。
 * 用法：xvfb-run -a npx electron test-recreate.js --no-sandbox
 * 被测目录默认本文件所在目录，可用环境变量 MB_APP_DIR 覆盖。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

try { Object.defineProperty(process, 'platform', { value: 'darwin' }); } catch (_) {}

const { app, BrowserWindow } = require('electron');
try { app.quit = () => {}; } catch (_) {} // 拦住 window-all-closed 的退出，模拟 macOS 关窗不退出

const appDir = process.env.MB_APP_DIR || __dirname;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-recreate-'));
app.setPath('userData', userData);

const server = http.createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<title>ok</title>hello');
});

function readGroups() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(userData, 'tabs.json'), 'utf8'));
    return Array.isArray(parsed.groups) ? parsed.groups.length : -1;
  } catch (_) { return -1; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/page`;
  const seed = {
    version: 2,
    groups: [1111, 2222].map((n) => ({
      id: 'g-' + n,
      partition: 'persist:group-' + n,
      name: '',
      activeTabId: 't-' + n,
      tabs: [{ id: 't-' + n, url }],
    })),
    closedGroups: [],
  };
  fs.writeFileSync(path.join(userData, 'tabs.json'), JSON.stringify(seed, null, 2));

  require(path.join(appDir, 'main.js'));

  await sleep(3500);
  const first = readGroups();
  const wins = BrowserWindow.getAllWindows();
  if (!wins.length) { console.log('RECREATE FAIL: no window'); process.exit(1); }
  wins[0].destroy();
  await sleep(1000);
  app.emit('activate');
  await sleep(3500);
  const after = readGroups();
  console.log(`RECREATE first=${first} after=${after}`);
  console.log(first === 2 && after === 2 ? 'RECREATE PASS' : 'RECREATE FAIL');
  process.exit(first === 2 && after === 2 ? 0 : 1);
})().catch((e) => { console.log('RECREATE ERROR', e && e.message); process.exit(1); });
