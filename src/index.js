// 潮汐 · TIDE —— 把人格、情绪、好感、记忆、名单串成一条消息管线。

import { DEFAULT_STATE, deriveMood, decay, applyDeltas, clamp01, clockLine } from './mood.js';
import { MemoryStore, createEpisode } from './memory.js';
import {
  tierCandidates,
  buildTierPrompt,
  parseTierReply,
  applyTierJudgement,
} from './judge.js';
import { DEFAULT_PERSONA, buildPersonaBlock } from './persona.js';
import { replyChance, canInitiate } from './policy.js';
import { parseTideReply, hasAnyDelta } from './tags.js';
import { applyStateToRelation } from './relations.js';

export { parseTideReply, hasAnyDelta, humanizeText } from './tags.js';

export { DEFAULT_STATE, deriveMood, decay, applyDeltas, clamp01, clockLine };
export { MemoryStore, createEpisode, evictionScore, matchEpisodes, recentLoops } from './memory.js';
export { tierCandidates, buildTierPrompt, parseTierReply, applyTierJudgement };
export { DEFAULT_PERSONA, buildPersonaBlock };
export { replyChance, canInitiate };
export {
  defaultRelation,
  decayRelation,
  nudgeWarmth,
  applyRelationEvent,
  applyStateToRelation,
  relationAttitude,
  WARMTH_SOFT_CAP,
  WARMTH_CEIL,
} from './relations.js';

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
    const parsed = parseTags(String(raw || ''));
    const { text: reply, deltas, memories } = parsed;

    if (deltas) {
      applyDeltas(this.state, deltas);
      if (person) applyStateToRelation(person, deltas, { now });
    }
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
    return { text: reply, skip: Boolean(parsed.skip), mood: this.mood, recalled: recalled.length };
  }
}

function moodBlock(s, d, person, fromOwner, now) {
  // 用感受说话，不把百分比仪表盘甩给模型，免得它照着设定演
  const feel = [];
  feel.push(
    s.mood < 0.35
      ? '心里有点烦，不太想搭理人'
      : s.mood < 0.62
        ? '心情说不上好也说不上坏'
        : '心情不错，人也软软的'
  );
  feel.push(s.energy < 0.3 ? '困得脑子发沉' : s.energy < 0.6 ? '有点累' : '精神还算可以');
  if (s.clingy > 0.7) feel.push('有点想找人说说话');
  else if (s.clingy < 0.35) feel.push('懒懒的，不想主动开口');
  if (s.hunger > 0.62) feel.push('肚子空空的');
  if (s.thirst > 0.62) feel.push('嗓子有点干');
  if (s.grudge > 0.45) feel.push('心里还堵着，没那么快消气');
  if (s.affection > 0.8) feel.push('跟人很熟了，说话不用端着');
  else if (s.affection < 0.4) feel.push('还没到热络的地步，留点距离');

  const parts = [clockLine(now), `${feel.join('，')}。`];
  if (person) {
    const w = Number(person.warmth) || 0;
    const res = Math.max(0, (Number(person.resentment) || 0) - Math.max(0, w));
    const attitude =
      res > 0.35
        ? '你心里还记着他之前让你不舒服的事，态度会冷一点，别装作没事'
        : w > 0.4
          ? '你对眼前这个人长期印象不错，说话可以软一点、近一点'
          : w < -0.15
            ? '你对眼前这个人长期印象不好，态度冷一点，别热络'
            : '你对眼前这个人态度一般，不冷不热就行';
    parts.push(`【对眼前这个人】${attitude}。`);
  }
  if (fromOwner) parts.push('这是自己人，不用端着。');

  const socialLine =
    d.social > 0.68
      ? '现在精神头还行，愿意多聊两句'
      : d.social > 0.4
        ? '现在不算累，话不会太多'
        : '现在有点提不起劲，能少说就少说';
  const irrLine =
    d.irritability > 0.55
      ? '心里有点燥，耐心不太够'
      : d.irritability > 0.32
        ? '心里有点小别扭，语气别太热络'
        : '心里挺平和';
  const attLine =
    d.attachment > 0.7
      ? '挺想跟眼前的人多说会儿话，有点黏人'
      : d.attachment > 0.45
        ? '愿意搭理，不过不强求'
        : '懒懒的，不太想主动凑过去';
  parts.push(`【此刻】${socialLine}，${irrLine}，${attLine}。`);
  parts.push('顺着这个状态来就好。别解释，也别提自己在什么状态。');
  parts.push(
    '隐藏标记按刚才这段对话对你的影响填 -3~3：普通聊天填 0，只有这句话本身明显让你开心或难受才填非零；别因为现在心情差就顺手继续给自己扣分。'
  );
  return parts.join('\n');
}

function memoryBlock(recalled) {
  if (!recalled?.length) return '';
  return `【想起】\n${recalled
    .map(({ episode }) => `- ${episode.text}${episode.feel ? `（${episode.feel}）` : ''}`)
    .join('\n')}`;
}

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
    skip: Boolean(parsed.skip),
    deltas: hasAnyDelta(deltas) ? deltas : null,
    memories: (parsed.memories || []).map((m) => ({
      ...m,
      people: m.who ? [{ id: m.who, name: m.who }] : [],
    })),
  };
}
