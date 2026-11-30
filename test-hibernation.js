'use strict';
// 分级休眠策略纯函数单测：node test-hibernation.js
const assert = require('assert');
const { HOT_GROUPS, IDLE_MS, CHECK_MS, planHibernation } = require('./hibernation');

assert.strictEqual(HOT_GROUPS, 3);
assert.strictEqual(IDLE_MS, 10 * 60 * 1000);
assert.strictEqual(CHECK_MS, 30 * 1000);

const NOW = 1700000000000;
const OLD = NOW - IDLE_MS - 60000; // 闲置已超过阈值
const meta = (id, lastUsedAt, extra) => ({ id, lastUsedAt, isActive: false, hibernated: false, ...(extra || {}) });

// 热备 3 组保护：5 个组全都闲置超标，只有最近使用的 3 个之外中招
{
  const metas = [
    meta('g1', NOW - 1000),
    meta('g2', NOW - 2000),
    meta('g3', NOW - 3000),
    meta('g4', OLD),
    meta('g5', OLD - 1000),
  ];
  assert.deepStrictEqual(planHibernation(metas, NOW), ['g4', 'g5']);
}

// MRU 排序：热备按 lastUsedAt 排而不是数组顺序，
// 排在数组后面但最近用过的组同样受保护
{
  const metas = [
    meta('old1', OLD),
    meta('new1', NOW - 1000),
    meta('old2', OLD - 5000),
    meta('new2', NOW - 2000),
    meta('new3', NOW - 3000),
  ];
  assert.deepStrictEqual(planHibernation(metas, NOW), ['old1', 'old2']);
}

// 闲置阈值：热备之外的组差 1 毫秒不到阈值不睡，恰好达到才睡
{
  const base = [meta('h1', NOW - 1000), meta('h2', NOW - 2000), meta('h3', NOW - 3000)];
  assert.deepStrictEqual(planHibernation([...base, meta('edge', NOW - IDLE_MS + 1)], NOW), []);
  assert.deepStrictEqual(planHibernation([...base, meta('edge', NOW - IDLE_MS)], NOW), ['edge']);
}

// 活跃组保护：活跃组哪怕 lastUsedAt 最旧、不在热备前 3，也不能睡
{
  const metas = [
    meta('act', OLD - 99999, { isActive: true }),
    meta('r1', NOW - 1000),
    meta('r2', NOW - 2000),
    meta('r3', NOW - 3000),
    meta('cold', OLD),
  ];
  assert.deepStrictEqual(planHibernation(metas, NOW), ['cold']);
}

// 已休眠跳过：已经在睡的组不重复出现在结果里
{
  const metas = [
    meta('h1', NOW - 1000),
    meta('h2', NOW - 2000),
    meta('h3', NOW - 3000),
    meta('zzz', OLD, { hibernated: true }),
    meta('cold', OLD),
  ];
  assert.deepStrictEqual(planHibernation(metas, NOW), ['cold']);
}

// 组数不超过热备数时谁都不睡；空/坏入参不炸
assert.deepStrictEqual(planHibernation([meta('a', OLD), meta('b', OLD)], NOW), []);
assert.deepStrictEqual(planHibernation([], NOW), []);
assert.deepStrictEqual(planHibernation(null, NOW), []);

console.log('HIBERNATION PASS');
