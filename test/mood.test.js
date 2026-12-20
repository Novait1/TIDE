import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STATE, deriveMood, decay, applyDeltas, clockLine, AFFECTION_CEIL } from '../src/mood.js';

const keys = ['mood', 'energy', 'clingy', 'hunger', 'thirst', 'grudge', 'affection'];

test('派生值永远在 0~1 且有界', () => {
  for (let i = 0; i < 5000; i++) {
    const s = {};
    for (const k of keys) s[k] = Math.random();
    const d = deriveMood(s);
    for (const v of Object.values(d)) {
      assert.ok(Number.isFinite(v), `非有限值: ${v}`);
      assert.ok(v >= 0 && v <= 1, `越界: ${v}`);
    }
  }
});

test('中等坏状态不会把烦躁顶满', () => {
  const d = deriveMood({ mood: 0.4, energy: 0.5, clingy: 0.5, hunger: 0.5, thirst: 0.5, grudge: 0.4, affection: 0.5 });
  assert.ok(d.irritability < 0.6, `烦躁过高: ${d.irritability}`);
});

test('累但开心时，依恋反而更高', () => {
  const base = { ...DEFAULT_STATE, mood: 0.9, affection: 0.8, clingy: 0.7, energy: 0.8 };
  const tired = { ...base, energy: 0.1 };
  assert.ok(deriveMood(tired).attachment > deriveMood(base).attachment);
});

test('时间流逝后所有字段仍在范围内', () => {
  const s = { ...DEFAULT_STATE, updated: 0 };
  for (const hours of [0.1, 1, 8, 24, 48]) {
    const cur = { ...s, updated: 0 };
    decay(cur, { hours, awake: hours < 12 });
    for (const k of keys) {
      assert.ok(Number.isFinite(cur[k]), `${k} 非有限`);
      assert.ok(cur[k] >= 0 && cur[k] <= 1, `${k} 越界: ${cur[k]}`);
    }
  }
});

test('状态标记不超过单次 ±3 的缩放', () => {
  const s = { ...DEFAULT_STATE };
  applyDeltas(s, { mood: 99, grudge: -99 });
  for (const k of keys) assert.ok(s[k] >= 0 && s[k] <= 1);
});

test('全局好感 0.8 以上收益递减，0.9 封顶', () => {
  const mid = { ...DEFAULT_STATE, affection: 0.5 };
  applyDeltas(mid, { affection: 3 });
  assert.ok(Math.abs(mid.affection - 0.59) < 1e-9);

  const high = { ...DEFAULT_STATE, affection: 0.85 };
  applyDeltas(high, { affection: 3 });
  assert.ok(high.affection > 0.85);
  assert.ok(high.affection - 0.85 < 0.05, '过软顶后收益应递减');

  const edge = { ...DEFAULT_STATE, affection: 0.89 };
  applyDeltas(edge, { affection: 3 });
  assert.ok(edge.affection <= AFFECTION_CEIL + 1e-9);
});

test('时钟行带真实时间、星期和时段', () => {
  assert.equal(clockLine(new Date(2026, 10, 15, 9, 5)), '【现在】09:05 周日（上午）');
  assert.equal(clockLine(new Date(2026, 10, 15, 0, 30)), '【现在】00:30 周日（半夜）');
});

test('心情和委屈靠近边界时增量递减，不会几句话就钉死', () => {
  const low = { ...DEFAULT_STATE, mood: 0.05 };
  applyDeltas(low, { mood: -3 });
  assert.ok(0.05 - low.mood < 0.01, `贴底时仍扣太多: ${low.mood}`);

  const high = { ...DEFAULT_STATE, grudge: 0.95 };
  applyDeltas(high, { grudge: 3 });
  assert.ok(high.grudge - 0.95 < 0.01, `委屈快满时仍涨太多: ${high.grudge}`);
});

test('心情恢复和委屈消退比旧版快', () => {
  const s = { ...DEFAULT_STATE, mood: 0.1, grudge: 1 };
  const cur = { ...s };
  decay(cur, { hours: 1, awake: true });
  assert.ok(cur.mood > 0.1 + (0.55 - 0.1) * 0.3, `恢复过慢: ${cur.mood}`);
  assert.ok(cur.grudge < Math.exp(-0.1), `委屈消退过慢: ${cur.grudge}`);
});
