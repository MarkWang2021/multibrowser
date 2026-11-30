'use strict';
// 验证右键菜单构建器（纯 node 测试，不需要 Electron）：
// 用法：node test-context-menu.js
const assert = require('node:assert');
const { buildPageMenuItems, buildTabMenuItems, buildGroupMenuItems } = require('./context-menu');

function actions(items) {
  return items.map((d) => (d.kind === 'separator' ? '|' : d.action));
}

function checkHygiene(items, label) {
  assert.ok(items.length > 0, label + ': 菜单不应为空');
  assert.notStrictEqual(items[0].kind, 'separator', label + ': 首项不能是分隔线');
  assert.notStrictEqual(items[items.length - 1].kind, 'separator', label + ': 末项不能是分隔线');
  for (let i = 1; i < items.length; i++) {
    assert.ok(
      !(items[i].kind === 'separator' && items[i - 1].kind === 'separator'),
      label + ': 不能有连续分隔线'
    );
  }
}

const FLAGS_ALL = { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
const NAV = { canGoBack: true, canGoForward: false };

// 1. 普通页面空白处：只有导航 + 检查
let items = buildPageMenuItems({}, NAV);
assert.deepStrictEqual(actions(items), ['back', 'forward', 'reload', '|', 'inspect']);
assert.strictEqual(items[0].enabled, true);
assert.strictEqual(items[1].enabled, false, '不能前进时前进应置灰');
checkHygiene(items, '空白页');

// 2. 链接上右键：链接段在最前
items = buildPageMenuItems({ linkURL: 'https://example.com/a' }, NAV);
assert.deepStrictEqual(actions(items),
  ['open-link-in-group-tab', 'copy-link', '|', 'back', 'forward', 'reload', '|', 'inspect']);
checkHygiene(items, '链接');

// 3. 图片上右键
items = buildPageMenuItems({ mediaType: 'image', srcURL: 'https://example.com/x.png' }, NAV);
assert.deepStrictEqual(actions(items),
  ['copy-image', 'save-image', '|', 'back', 'forward', 'reload', '|', 'inspect']);
checkHygiene(items, '图片');

// 4. 选中文字：复制 + 搜索（长选区标签要截断）
const longText = '很长很长很长很长很长很长很长很长很长很长的选中文字';
items = buildPageMenuItems({ selectionText: longText }, NAV);
assert.deepStrictEqual(actions(items),
  ['copy-selection', 'search-selection', '|', 'back', 'forward', 'reload', '|', 'inspect']);
assert.ok(items[1].label.includes('…'), '长选区搜索标签应带省略号');
checkHygiene(items, '选区');

// 5. 输入框：编辑段（含撤销/重做），且不出导航之外的链接/选区段
items = buildPageMenuItems(
  { isEditable: true, editFlags: FLAGS_ALL, selectionText: 'abc' }, NAV);
assert.deepStrictEqual(actions(items),
  ['undo', 'redo', '|', 'cut', 'copy', 'paste', 'select-all', '|', 'back', 'forward', 'reload', '|', 'inspect']);
checkHygiene(items, '输入框');

// 6. 输入框但剪贴板为空：粘贴置灰
items = buildPageMenuItems(
  { isEditable: true, editFlags: { canCut: true, canCopy: true, canPaste: false, canSelectAll: true } }, NAV);
const paste = items.find((d) => d.action === 'paste');
assert.strictEqual(paste.enabled, false);
assert.ok(!items.some((d) => d.action === 'undo'), '不可撤销时不应出现撤销项');
checkHygiene(items, '输入框置灰');

// 7. 设置窗口模式：不要导航与检查
items = buildPageMenuItems(
  { isEditable: true, editFlags: FLAGS_ALL }, NAV, { includeNav: false, includeInspect: false });
assert.ok(!items.some((d) => ['back', 'forward', 'reload', 'inspect'].includes(d.action)));
checkHygiene(items, '设置窗口');

// 8. 标签菜单：中间的标签，三项全可用，带复制网址
items = buildTabMenuItems({ url: 'https://example.com', indexInGroup: 1, tabCountInGroup: 3 });
assert.deepStrictEqual(actions(items),
  ['close-tab', 'close-other-tabs', 'close-tabs-to-right', '|', 'copy-url']);
assert.ok(items.every((d) => d.kind === 'separator' || d.enabled));

// 9. 标签菜单：组里唯一的标签 + 空白页 URL
items = buildTabMenuItems({ url: 'about:blank', indexInGroup: 0, tabCountInGroup: 1 });
assert.deepStrictEqual(actions(items), ['close-tab', 'close-other-tabs', 'close-tabs-to-right']);
assert.strictEqual(items[1].enabled, false, '唯一标签时关闭其他应置灰');
assert.strictEqual(items[2].enabled, false, '没有右侧标签时关闭右侧应置灰');
checkHygiene(items, '标签菜单');

// 10. 组菜单：新建标签 / 重命名 / 关闭该组。1.3.0 起备份收进顶部
// 「备份」菜单，组右键不再有登录状态导入/导出两项。
items = buildGroupMenuItems({});
assert.deepStrictEqual(actions(items),
  ['new-tab-in-group', 'rename-group', '|', 'close-group']);
assert.ok(!items.some((d) => d.action === 'export-session' || d.action === 'import-session'),
  '组菜单不应再有登录状态导入/导出');
checkHygiene(items, '组菜单');

console.log('CONTEXT MENU PASS');
