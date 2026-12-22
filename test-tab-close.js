'use strict';
// 验证关标签后停在原组（纯 node 测试）：node test-tab-close.js
const assert = require('node:assert');
const { pickSameGroupTabId } = require('./tab-close');

// 贾斯汀组 2 个标签，关掉第二个（组内最后一个）：应激活同组第一个，不跳维达组
assert.strictEqual(pickSameGroupTabId([{ id: 'j1' }], 1), 'j1');
// 关掉第一个：激活原位置的下一个（同组第二个）
assert.strictEqual(pickSameGroupTabId([{ id: 'j2' }], 0), 'j2');
// 3 个标签关中间：激活右侧相邻
assert.strictEqual(pickSameGroupTabId([{ id: 'a' }, { id: 'c' }], 1), 'c');
// 3 个标签关最后一个：激活新的最后一个
assert.strictEqual(pickSameGroupTabId([{ id: 'a' }, { id: 'b' }], 2), 'b');
// 同组关空：返回 null，调用方才允许切组
assert.strictEqual(pickSameGroupTabId([], 0), null);

console.log('TAB CLOSE PASS');
