'use strict';
// 分级休眠设置纯函数单测：node test-hibernation-settings.js
const assert = require('assert');
const { defaultSettings, normalizeSettings, validateSettings } = require('./hibernation-settings');

// 默认值
assert.deepStrictEqual(defaultSettings(), { enabled: true, hotGroups: 3, idleMinutes: 10, prewarm: true });

// normalize：空/坏入参回落全默认
assert.deepStrictEqual(normalizeSettings(null), defaultSettings());
assert.deepStrictEqual(normalizeSettings(undefined), defaultSettings());
assert.deepStrictEqual(normalizeSettings('nope'), defaultSettings());
assert.deepStrictEqual(normalizeSettings({}), defaultSettings());

// normalize：给了的字段保留，缺的补默认
assert.deepStrictEqual(
  normalizeSettings({ enabled: false }),
  { enabled: false, hotGroups: 3, idleMinutes: 10, prewarm: true });
assert.deepStrictEqual(
  normalizeSettings({ hotGroups: 5, prewarm: false }),
  { enabled: true, hotGroups: 5, idleMinutes: 10, prewarm: false });

// normalize：数字取整后钳到区间内
assert.strictEqual(normalizeSettings({ hotGroups: 0 }).hotGroups, 1);
assert.strictEqual(normalizeSettings({ hotGroups: 99 }).hotGroups, 10);
assert.strictEqual(normalizeSettings({ hotGroups: 4.6 }).hotGroups, 5);
assert.strictEqual(normalizeSettings({ idleMinutes: 0 }).idleMinutes, 1);
assert.strictEqual(normalizeSettings({ idleMinutes: 999 }).idleMinutes, 120);
assert.strictEqual(normalizeSettings({ idleMinutes: 30.4 }).idleMinutes, 30);

// normalize：非数字回落默认值；字符串数字可收；布尔按真值
assert.strictEqual(normalizeSettings({ hotGroups: 'abc' }).hotGroups, 3);
assert.strictEqual(normalizeSettings({ idleMinutes: NaN }).idleMinutes, 10);
assert.strictEqual(normalizeSettings({ hotGroups: '6' }).hotGroups, 6);
assert.strictEqual(normalizeSettings({ enabled: 0 }).enabled, false);
assert.strictEqual(normalizeSettings({ prewarm: 1 }).prewarm, true);

// validate：合法返回 null（含缺字段——补全是 normalize 的事）
assert.strictEqual(validateSettings(defaultSettings()), null);
assert.strictEqual(validateSettings({}), null);
assert.strictEqual(validateSettings({ hotGroups: 1, idleMinutes: 120 }), null);
assert.strictEqual(validateSettings({ hotGroups: 10, idleMinutes: 1 }), null);
assert.strictEqual(validateSettings({ hotGroups: '', idleMinutes: null }), null);

// validate：非对象报错
assert.strictEqual(validateSettings(null), '配置无效');
assert.strictEqual(validateSettings(42), '配置无效');

// validate：非整数/越界给中文错误
assert.strictEqual(validateSettings({ hotGroups: 0 }), '热备组数必须是 1-10 的整数');
assert.strictEqual(validateSettings({ hotGroups: 11 }), '热备组数必须是 1-10 的整数');
assert.strictEqual(validateSettings({ hotGroups: 2.5 }), '热备组数必须是 1-10 的整数');
assert.strictEqual(validateSettings({ hotGroups: 'x' }), '热备组数必须是 1-10 的整数');
assert.strictEqual(validateSettings({ idleMinutes: 0 }), '闲置分钟数必须是 1-120 的整数');
assert.strictEqual(validateSettings({ idleMinutes: 121 }), '闲置分钟数必须是 1-120 的整数');
assert.strictEqual(validateSettings({ idleMinutes: 10.5 }), '闲置分钟数必须是 1-120 的整数');

console.log('HIBERNATION SETTINGS PASS');
