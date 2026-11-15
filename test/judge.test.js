import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tierCandidates,
  buildTierPrompt,
  parseTierReply,
  applyTierJudgement,
} from '../src/judge.js';

const DAY = 86400e3;
const now = Date.parse('2026-11-15T12:00:00Z');
let seq = 0;
const ep = (over = {}) => ({
  id: `ep-${++seq}`,
  text: `普通的一件小事 ${seq}`,
  importance: 2,
  at: now - 5 * DAY,
  ...over,
});

test('只挑边界档，硬保档不交出去', () => {
  const eps = [
    ep(),
    ep({ people: [{ id: 'o1', name: '老板' }] }),
    ep({ text: '老板今天又熬夜了' }),
    ep({ sensitive: true }),
    ep({ valence: 0.5 }),
    ep({ recalls: 1 }),
    ep({ at: now - 20 * DAY }),
    ep({ at: now - DAY }),
    ep({ importance: 5 }),
    ep({ scope: 'terminal' }),
    ep({ tierJudgedAt: now }),
    ep({ invalid: true }),
  ];
  const picked = tierCandidates(eps, { now, ownerIds: ['o1'], ownerNames: ['老板'] });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].id, 'ep-1');
});

test('和没了结的事相关的记忆不进判断', () => {
  const e = ep({ text: '说好周末一起看电影' });
  assert.equal(tierCandidates([e], { now, loops: ['周末一起看电影的事'] }).length, 0);
  assert.equal(tierCandidates([e], { now }).length, 1);
});

test('候选取最老的，且不超过批量上限', () => {
  const eps = Array.from({ length: 8 }, (_, i) => ep({ at: now - (4 + i) * DAY }));
  const picked = tierCandidates(eps, { now, batch: 3 });
  assert.equal(picked.length, 3);
  assert.ok(picked[0].at <= picked[1].at && picked[1].at <= picked[2].at);
});

test('提示里带编号和情绪标签', () => {
  const prompt = buildTierPrompt([ep({ feel: '烦', text: '排队排了很久' }), ep({ text: '忘了买盐' })]);
  assert.match(prompt, /1\. \[烦\] 排队排了很久/);
  assert.match(prompt, /2\. 忘了买盐/);
  assert.match(prompt, /"forget"/);
});

test('宽松解析 JSON，拿不到就返回 null', () => {
  assert.deepEqual(parseTierReply('好的 {"forget":[1,3]}'), [1, 3]);
  assert.deepEqual(parseTierReply('{"forget":[]}'), []);
  assert.equal(parseTierReply('不清楚'), null);
  assert.equal(parseTierReply('{"other":1}'), null);
});

test('大批量一次最多忘 60%，其余标已判', () => {
  const cands = Array.from({ length: 10 }, () => ep());
  const r = applyTierJudgement(cands, [1, 2, 3, 4, 5, 6, 7, 8], { now });
  assert.equal(r.considered, 10);
  assert.equal(r.forgot, 6);
  assert.equal(r.capped, true);
  const kept = cands.filter((e) => !e.invalid);
  assert.equal(kept.length, 4);
  assert.ok(kept.every((e) => e.tierJudgedAt === now));
  assert.ok(cands.filter((e) => e.invalid).every((e) => e.invalidReason === 'nightly-tier'));
});

test('小批量直接信任；越界编号忽略', () => {
  const cands = [ep(), ep()];
  const r = applyTierJudgement(cands, [1, 99, 1], { now });
  assert.equal(r.forgot, 1);
  assert.equal(cands[0].invalid, true);
  assert.equal(cands[1].invalid, undefined);
  assert.equal(cands[1].tierJudgedAt, now);
});
