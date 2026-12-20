import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultRelation,
  nudgeWarmth,
  applyRelationEvent,
  applyStateToRelation,
  relationAttitude,
  WARMTH_CEIL,
} from '../src/relations.js';

const day1 = Date.parse('2026-12-16T10:00:00+08:00');
const day2 = Date.parse('2026-12-17T10:00:00+08:00');

test('对人的好感共用每日预算', () => {
  const rel = defaultRelation('u1', '某人');
  nudgeWarmth(rel, 0.1, { now: day1 });
  nudgeWarmth(rel, 0.1, { now: day1 });
  assert.ok(Math.abs(rel.warmth - 0.15) < 1e-9);
  nudgeWarmth(rel, 0.1, { now: day2 });
  assert.ok(Math.abs(rel.warmth - 0.25) < 1e-9);
});

test('对人的好感 0.8 以上收益递减、0.9 封顶', () => {
  const normal = { ...defaultRelation('u0'), warmth: 0.5 };
  nudgeWarmth(normal, 0.1, { now: day1 });
  assert.ok(Math.abs(normal.warmth - 0.6) < 1e-9);

  const high = { ...defaultRelation('u1'), warmth: 0.82 };
  nudgeWarmth(high, 0.1, { now: day1 });
  assert.ok(high.warmth > 0.82 && high.warmth - 0.82 < 0.05, `过软顶后收益应递减: ${high.warmth}`);

  const edge = { ...defaultRelation('u2'), warmth: 0.89 };
  nudgeWarmth(edge, 3, { now: day1 });
  assert.ok(edge.warmth <= WARMTH_CEIL + 1e-9);
});

test('负向好感也有每日预算', () => {
  const rel = defaultRelation('u1', '某人');
  nudgeWarmth(rel, -0.2, { now: day1 });
  nudgeWarmth(rel, -0.2, { now: day1 });
  assert.ok(Math.abs(rel.warmth + 0.2) < 1e-9);
});

test('芥蒂越高涨得越慢，好态度会消掉一点', () => {
  const a = defaultRelation('u1');
  applyStateToRelation(a, { grudge: 3 }, { now: day1 });
  const first = a.resentment;
  assert.ok(first >= 0.08 && first <= 0.09);
  applyStateToRelation(a, { grudge: 3 }, { now: day1 });
  assert.ok(a.resentment - first < first, '第二次涨得应更慢');

  const b = { ...defaultRelation('u2'), resentment: 0.5 };
  applyStateToRelation(b, { affection: 3 }, { now: day1 });
  assert.ok(b.resentment < 0.5);
});

test('一次互动的好感走每日预算', () => {
  const rel = defaultRelation('u1');
  applyRelationEvent(rel, { warmth: 0.1, now: day1 });
  applyRelationEvent(rel, { warmth: 0.1, now: day1 });
  assert.ok(Math.abs(rel.warmth - 0.15) < 1e-9);
  assert.equal(rel.msgs, 2);
});

test('好感能抵消一部分芥蒂，不会让旧委屈永远压过现在', () => {
  assert.equal(relationAttitude({ warmth: 0.76, resentment: 0.5 }), '亲近');
  assert.equal(relationAttitude({ warmth: 0, resentment: 0.5 }), '心里有芥蒂');
  assert.equal(relationAttitude({ warmth: -0.5, resentment: 0 }), '不太想理');
});
