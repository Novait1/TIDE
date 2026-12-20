import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, createEpisode, strengthAt, scopeAllows, evictionScore, keywords, overlap } from '../src/memory.js';

const now = Date.parse('2026-11-03T12:00:00Z');
const mk = (over = {}) =>
  createEpisode({
    text: '一起吃了顿饭',
    importance: 3,
    at: now,
    ...over,
  });

test('记忆强度随时间衰减，被想起会加固', () => {
  const ep = mk({ at: now - 30 * 86400e3 });
  const before = strengthAt(ep, now);
  assert.ok(before > 0 && before < 1);
  ep.recalls = 5;
  assert.ok(strengthAt(ep, now) > before);
});

test('敏感记忆默认不跨场景', () => {
  const ep = mk({ sensitive: true, scope: 'group:1' });
  assert.equal(scopeAllows(ep, 'group:1'), true);
  assert.equal(scopeAllows(ep, 'group:2'), false);
});

test('敏感记忆跨场景只召回公开版，并去掉人物信息', async () => {
  const store = new MemoryStore({
    episodes: [
      mk({
        text: '在 group:1 被某人气到了',
        sensitive: true,
        scope: 'group:1',
        publicText: '有件事让我不太舒服',
        people: [{ id: 'u1', name: '某人' }],
      }),
    ],
  });
  const hit = await store.recall({ text: '不舒服', key: 'group:2', now });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].episode.text, '有件事让我不太舒服');
  assert.deepEqual(hit[0].episode.people, []);
});

test('没有公开版的敏感记忆不会出现在别的场景', async () => {
  const store = new MemoryStore({
    episodes: [mk({ sensitive: true, scope: 'group:1' })],
  });
  assert.equal((await store.recall({ text: '饭', key: 'group:2', now })).length, 0);
});

test('召回有数量上限，并会记录次数', async () => {
  const store = new MemoryStore({
    episodes: Array.from({ length: 10 }, (_, i) => mk({ text: `第 ${i} 次一起吃饭` })),
  });
  const hits = await store.recall({ text: '吃饭', key: 'private:1', limit: 3, now });
  assert.equal(hits.length, 3);
  for (const e of store.episodes) assert.ok(e.recalls >= 0 && e.recalls <= 1);
});

test('超过容量时按重要度加权淘汰，低价值老记忆先走', () => {
  const t = now;
  const store = new MemoryStore({ maxEpisodes: 3 });
  const add = (text, importance, daysAgo = 0) =>
    store.add(mk({ text, importance, at: t - daysAgo * 86400e3 }), { now: t });
  add('低价值的老事', 1, 10);
  add('中价值的老事', 3, 10);
  add('很重要的老事', 5, 10);
  add('新来的普通事', 2, 0);

  assert.equal(store.episodes.length, 3);
  assert.ok(!store.episodes.some((e) => e.text === '低价值的老事'));
  assert.ok(store.episodes.some((e) => e.text === '很重要的老事'));
});

test('evictionScore 给高重要度更高权重', () => {
  const a = mk({ importance: 1, at: now - 5 * 86400e3 });
  const b = mk({ importance: 5, at: now - 5 * 86400e3 });
  assert.ok(evictionScore(b, now) > evictionScore(a, now));
});

test('中文按二元组提取词元，长句也能算相关', () => {
  assert.ok(overlap(keywords('周末一起看电影'), keywords('说好周末一起看电影的事')) > 0.5);
});

test('recentLoops 按人、按时间筛选没了结的事', async () => {
  const { recentLoops } = await import('../src/memory.js');
  const loops = [
    { text: '答应下次给他带奶茶', at: now, with: { id: 'u1', name: '阿明' } },
    { text: '说好周末一起看电影', at: now - 1000, with: { id: 'u2', name: '小红' } },
    { text: '很久以前的旧事', at: now - 30 * 86400e3, with: { id: 'u1', name: '阿明' } },
  ];
  assert.deepEqual(recentLoops(loops, { forId: 'u1', now }), ['答应下次给他带奶茶']);
  assert.equal(recentLoops(loops, { name: '小红', now }).length, 1);
  assert.equal(recentLoops(loops, { now }).length, 2);
});

test('忘掉记忆带 allow 过滤，忘掉的不再被召回', async () => {
  const a = mk({ text: '一起吃了火锅', scope: 'private:u1', people: [{ id: 'u1' }] });
  a.id = 'a';
  const b = mk({ text: '一起吃了烧烤', scope: 'private:u2', people: [{ id: 'u2' }] });
  b.id = 'b';
  const store = new MemoryStore({ episodes: [a, b] });
  const hits = store.forget({ query: '一起吃', allow: (ep) => ep.scope === 'private:u1', now });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'a');
  assert.equal(hits[0].invalid, true);
  const recalled = await store.recall({ text: '吃', key: 'private:u1', now });
  assert.ok(!recalled.some((r) => r.episode.id === 'a'));
});

test('更正记忆会替换旧记忆，新记忆重要度更高', async () => {
  const old = mk({ text: '他喜欢喝咖啡', scope: 'private:u1', people: [{ id: 'u1' }] });
  old.id = 'old';
  const store = new MemoryStore({ episodes: [old] });
  const r = store.correct({ query: '咖啡', correction: '他其实不喝咖啡，喜欢喝茶', now });
  assert.equal(r.old.length, 1);
  assert.equal(r.old[0].supersededBy, r.ep.id);
  assert.equal(r.ep.source, 'correction');
  assert.ok(r.ep.importance >= 4);
  const recalled = await store.recall({ text: '咖啡 茶', key: 'private:u1', now });
  assert.ok(recalled.every((x) => x.episode.id !== 'old'));
});
