import test from 'node:test';
import assert from 'node:assert/strict';
import { Tide, parseTags, MemoryStore, DEFAULT_PERSONA, buildPersonaBlock } from '../src/index.js';

test('隐藏标记被解析并从正文里删掉', () => {
  const r = parseTags(
    '好呀<state mood="+1" grudge="-2"/><remember who="某人" feel="暖" weight="3">一起吃了顿饭</remember>'
  );
  assert.equal(r.text, '好呀');
  assert.deepEqual(r.deltas, { mood: 1, grudge: -2 });
  assert.equal(r.memories.length, 1);
  assert.equal(r.memories[0].importance, 3);
  assert.equal(r.memories[0].feel, '暖');
});

test('Tide 管线会更新情绪、召回记忆、写入新记忆', async () => {
  const memory = new MemoryStore();
  memory.add({
    id: 'old',
    text: '他说过最近睡得不太好',
    people: [{ id: 'u1', name: '某人' }],
    importance: 3,
    scope: 'private:u1',
    at: Date.now() - 2 * 86400e3,
    strength0: 1,
    recalls: 0,
  });

  const tide = new Tide({
    llm: async () => '那就早点睡 (´・ω・`)<state mood="+1"/><remember who="某人">他说最近很累</remember>',
    memory,
    state: { mood: 0.4 },
  });

  const before = tide.state.mood;
  const res = await tide.handle({ text: '今天好累', key: 'private:u1', person: { id: 'u1', name: '某人' } });

  assert.ok(res.text.includes('早点睡'));
  assert.ok(!res.text.includes('<state'));
  assert.ok(tide.state.mood > before);
  assert.equal(res.recalled, 1);
  assert.equal(memory.episodes.length, 2);
  assert.equal(memory.episodes[1].text, '他说最近很累');
});

test('标签格式不完美时也不崩、不漏', () => {
  // 单引号 + 全角等号
  const a = parseTags("好呀<state mood='1' affection＝'2'/>");
  assert.equal(a.text, '好呀');
  assert.deepEqual(a.deltas, { mood: 1, affection: 2 });

  // 未闭合的 state：能读多少读多少，标签不能漏进正文
  const b = parseTags('好呀<state mood="1"');
  assert.equal(b.text, '好呀');
  assert.deepEqual(b.deltas, { mood: 1 });

  // 未闭合的 remember：整段丢掉，不把半截标签发出去
  const c = parseTags('记下了<remember who="某人">没闭合');
  assert.equal(c.text, '记下了');
  assert.equal(c.memories.length, 0);

  // 模型常把标签包在代码块里
  const d = parseTags('```\n好呀<state mood="1"/>\n```');
  assert.equal(d.text, '好呀');
  assert.deepEqual(d.deltas, { mood: 1 });
});

test('人格块包含身份、风格和底线', () => {
  const block = buildPersonaBlock({
    ...DEFAULT_PERSONA,
    name: '示例',
    identity: ['你是示例。'],
    boundaries: ['不泄密。'],
  });
  assert.ok(block.includes('示例'));
  assert.ok(block.includes('不泄密'));
  assert.ok(block.includes('颜文字'));
});

test('没有 llm 时直接报错，避免静默失效', () => {
  assert.throws(() => new Tide({}), /llm/);
});

test('提示里带真实时钟，而不是让模型猜时间', async () => {
  let seen = '';
  const tide = new Tide({
    llm: async (prompt) => {
      seen = prompt;
      return '在的';
    },
    now: () => Date.parse('2026-11-15T03:05:00Z'),
  });
  await tide.handle({ text: '在吗', key: 'private:1' });
  assert.match(seen, /【现在】\d{2}:\d{2} 周[日一二三四五六]（/);
});

test('<skip/> 会被解析成 skip 标志并从正文里清掉', () => {
  const a = parseTags('<skip/>');
  assert.equal(a.skip, true);
  assert.equal(a.text, '');
  const b = parseTags('嗯<state mood="0"/><skip />');
  assert.equal(b.skip, true);
  assert.equal(b.text, '嗯');
  const c = parseTags('普通回复');
  assert.equal(c.skip, false);
});

test('humanizeText 清掉 Markdown 和助手套话', async () => {
  const { humanizeText } = await import('../src/index.js');
  assert.equal(humanizeText('**好呀**：\n- 第一点\n- 第二点'), '好呀：\n第一点\n第二点');
  assert.equal(humanizeText('作为一个AI，我觉得这样不错。希望对你有帮助！'), '我觉得这样不错。');
  const parsed = parseTags('**好呀**<state mood="1"/>');
  assert.equal(parsed.text, '好呀');
});

test('状态提示用感受说话，不甩百分比仪表盘', async () => {
  let seen = '';
  const tide = new Tide({
    llm: async (prompt) => {
      seen = prompt;
      return '嗯';
    },
    now: () => Date.parse('2026-12-16T13:00:00Z'),
  });
  await tide.handle({ text: '在吗', key: 'private:1', person: { id: '1', warmth: 0.7, resentment: 0.1 } });
  assert.ok(!/社交电量\s*\d+/.test(seen), '不应出现百分比仪表盘');
  assert.ok(!/\d+%/.test(seen));
  assert.match(seen, /【此刻】/);
  assert.match(seen, /普通聊天填 0/);
  assert.match(seen, /长期印象不错/);
});

test('回复的 state 增量会轻轻染色对这个人的长期印象', async () => {
  const nice = { id: 'u1', name: '某人', warmth: 0.2, resentment: 0.2, msgs: 0 };
  const tide1 = new Tide({
    llm: async () => '好呀<state affection="3"/>',
    state: { affection: 0.5 },
  });
  await tide1.handle({ text: '今天陪你聊天', key: 'private:u1', person: nice });
  assert.ok(nice.warmth > 0.2);
  assert.ok(nice.resentment < 0.2, '好态度应消掉一点芥蒂');

  const hurt = { id: 'u2', name: '某人', warmth: 0.2, resentment: 0, msgs: 0 };
  const tide2 = new Tide({
    llm: async () => '哼<state grudge="2"/>',
    state: { affection: 0.5 },
  });
  await tide2.handle({ text: '惹你不高兴了', key: 'private:u2', person: hurt });
  assert.ok(hurt.warmth < 0.2);
  assert.ok(hurt.resentment > 0);
});
