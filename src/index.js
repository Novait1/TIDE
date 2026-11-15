// 潮汐 · TIDE —— 把人格、情绪、好感、记忆、名单串成一条消息管线。

import { DEFAULT_STATE, deriveMood, decay, applyDeltas, clamp01, clockLine } from './mood.js';
import { MemoryStore, createEpisode, evictionScore } from './memory.js';
import {
  tierCandidates,
  buildTierPrompt,
  parseTierReply,
  applyTierJudgement,
} from './judge.js';
import { DEFAULT_PERSONA, buildPersonaBlock } from './persona.js';
import { replyChance, canInitiate } from './policy.js';
import { parseTideReply, hasAnyDelta } from './tags.js';

export { parseTideReply, hasAnyDelta } from './tags.js';

export { DEFAULT_STATE, deriveMood, decay, applyDeltas, clamp01, clockLine };
export { MemoryStore, createEpisode, evictionScore };
export { tierCandidates, buildTierPrompt, parseTierReply, applyTierJudgement };
export { DEFAULT_PERSONA, buildPersonaBlock };
export { replyChance, canInitiate };

export class Tide {
  /**
   * @param {object} opts
   * @param {object} opts.llm        (prompt, ctx) => Promise<string>
   * @param {object} opts.persona    人格配置
   * @param {MemoryStore} opts.memory
   * @param {object} opts.state      初始状态
   * @param {() => number} opts.now  可注入时钟
   * @param {(date:Date)=>boolean} opts.awake 是否醒着（影响精力）
   */
  constructor({
    llm,
    persona = DEFAULT_PERSONA,
    memory = new MemoryStore(),
    state = {},
    now = () => Date.now(),
    awake = () => {
      const h = new Date().getHours();
      return h >= 7 && h < 23;
    },
  } = {}) {
    if (typeof llm !== 'function') throw new Error('Tide 需要一个 llm(prompt) 函数');
    this.llm = llm;
    this.persona = persona;
    this.memory = memory;
    this.state = { ...DEFAULT_STATE, ...state, updated: state.updated || now() };
    this.now = now;
    this.awake = awake;
  }

  get mood() {
    return deriveMood(this.state);
  }

  /** 让时间流逝到当下 */
  tick() {
    const now = this.now();
    const hours = Math.max(0, (now - (this.state.updated || now)) / 3600e3);
    decay(this.state, { hours, awake: this.awake(new Date(now)) });
    this.state.updated = now;
    return this.state;
  }

  /**
   * 一条消息进来：情绪衰减 → 召回 → 拼提示 → 调模型 → 落状态和记忆。
   * 名单/额度不在这里拦，交给 policy.canInitiate 在发起侧判断。
   */
  async handle({ text = '', key = '', person = null, fromOwner = false, isGroup = false } = {}) {
    this.tick();
    const now = this.now();
    const derived = this.mood;

    const recalled = await this.memory.recall({
      text,
      key,
      personIds: person ? [String(person.id)] : [],
      now,
      karma: derived.irritability - 0.3,
    });

    const prompt = [
      buildPersonaBlock(this.persona),
      moodBlock(this.state, derived, person, fromOwner, now),
      memoryBlock(recalled),
      `【当前消息】\n${text}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const raw = await this.llm(prompt, { key, person, isGroup, fromOwner });
    const { text: reply, deltas, memories } = parseTags(String(raw || ''));

    if (deltas) applyDeltas(this.state, deltas);
    for (const m of memories) {
      this.memory.add(
        createEpisode({
          ...m,
          scope: key,
          source: 'chat',
          at: now,
        }),
        { now }
      );
    }
    this.tick();
    return { text: reply, mood: this.mood, recalled: recalled.length };
  }
}

function moodBlock(s, d, person, fromOwner, now) {
  const parts = [
    clockLine(now),
    `【此刻】社交电量 ${pct(d.social)}，烦躁 ${pct(d.irritability)}，依恋 ${pct(d.attachment)}。`,
  ];
  if (s.hunger > 0.65) parts.push('肚子饿了。');
  if (s.thirst > 0.65) parts.push('有点渴。');
  if (s.energy < 0.3) parts.push('有点累。');
  if (person) {
    const w = Math.round(((person.warmth ?? 0) + 1) / 2 * 100);
    parts.push(`【对眼前这个人】好感约 ${w}/100${(person.resentment ?? 0) > 0.35 ? '，心里还有点堵' : ''}。`);
  }
  if (fromOwner) parts.push('这是自己人，不用端着。');
  parts.push('按这个感觉说话，别解释状态。');
  return parts.join('\n');
}

function memoryBlock(recalled) {
  if (!recalled?.length) return '';
  return `【想起】\n${recalled
    .map(({ episode }) => `- ${episode.text}${episode.feel ? `（${episode.feel}）` : ''}`)
    .join('\n')}`;
}

const pct = (v) => Math.round(clamp01(v) * 100);

/**
 * 兼容旧 API：解析 <state> 和 <remember>。
 * 真正的解析在 tags.js：单引号、全角、未闭合标签和代码块都有兜底。
 * 返回的 deltas 只包含实际出现的字段；没有状态标记时为 null。
 */
export function parseTags(text) {
  const parsed = parseTideReply(text);
  const deltas = {};
  for (const [k, v] of Object.entries(parsed.deltas || {})) {
    if (Number(v)) deltas[k] = Number(v);
  }
  return {
    text: parsed.text,
    deltas: hasAnyDelta(deltas) ? deltas : null,
    memories: (parsed.memories || []).map((m) => ({
      ...m,
      people: m.who ? [{ id: m.who, name: m.who }] : [],
    })),
  };
}
