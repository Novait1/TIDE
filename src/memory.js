// 海底 · 记忆层
// 事实账本：只记录，不直接下判断。强度随时间衰减，被想起会加固。

const DAY = 86400e3;

/** 默认记忆上限；0 或负数表示不设上限。 */
export const MAX_EPISODES = 1200;

export function createEpisode({
  text,
  people = [],
  feel = '',
  importance = 2,
  scope = '',
  sensitive = false,
  publicText = '',
  source = '',
  at = Date.now(),
}) {
  return {
    id: `${at.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    people,
    feel,
    importance: Math.max(1, Math.min(5, importance)),
    scope,
    sensitive,
    publicText,
    source,
    at,
    strength0: 1,
    recalls: 0,
    lastRecall: 0,
  };
}

/** strength(t) = strength0 * 2^(-Δt/H) + min(0.5, 0.15*ln(1+recalls)) */
export function strengthAt(ep, now = Date.now()) {
  const H = Math.max(3, Math.min(90, 3 + 6 * ep.importance + 2 * Math.log(1 + (ep.recalls || 0))));
  const dt = Math.max(0, now - ep.at) / DAY;
  return (ep.strength0 || 1) * 2 ** (-dt / H) + Math.min(0.5, 0.15 * Math.log(1 + (ep.recalls || 0)));
}

/**
 * 淘汰排序用：在有效强度上给重要度加权。
 * 避免被反复召回的老账挤掉新发生的重要事。imp3 权重 1.0，imp1 0.7，imp5 1.3。
 */
export function evictionScore(ep, now = Date.now()) {
  const importance = Math.max(1, Math.min(5, Number(ep.importance) || 2));
  return strengthAt(ep, now) * (1 + 0.15 * (importance - 3));
}

/** 敏感记忆是否允许在这个场景召回 */
export function scopeAllows(ep, key, personIds = []) {
  if (!ep.sensitive) return true;
  if (ep.scope && ep.scope === key) return true;
  if (String(key).startsWith('private:')) {
    const uid = String(key).slice(8);
    if ((ep.people || []).some((p) => String(p.id ?? p) === uid)) return true;
  }
  return false;
}

export class MemoryStore {
  constructor({ episodes = [], embed = null, maxEpisodes = MAX_EPISODES } = {}) {
    this.episodes = episodes;
    this.embed = embed; // 可选：(text) => Promise<number[]>
    this.maxEpisodes = maxEpisodes;
  }

  /**
   * 加入一条记忆；超过上限时按 evictionScore 从高到低保留。
   * 注意：淘汰会重排 this.episodes，顺序不再保证按时间。
   */
  add(ep, { now = Date.now() } = {}) {
    this.episodes.push(ep);
    this.evictOverflow(now);
    return ep;
  }

  /** 裁剪到上限，返回被淘汰的条目 */
  evictOverflow(now = Date.now()) {
    if (!(this.maxEpisodes > 0) || this.episodes.length <= this.maxEpisodes) return [];
    this.episodes.sort((a, b) => evictionScore(b, now) - evictionScore(a, now));
    const evicted = this.episodes.slice(this.maxEpisodes);
    this.episodes = this.episodes.slice(0, this.maxEpisodes);
    return evicted;
  }

  /**
   * 召回：关键词重合 + 可选向量 + 强度。
   * 生产环境可以再加“在场的人”“当前心情”一起打分。
   */
  async recall({ text = '', key = '', personIds = [], limit = 5, now = Date.now(), karma = 0 } = {}) {
    const words = keywords(text);
    const qv = this.embed ? await this.embed(text).catch(() => null) : null;
    const scored = [];

    for (const ep of this.episodes) {
      // 敏感记忆跨场景时只给公开版；没有公开版就不跨
      let view = ep;
      if (!scopeAllows(ep, key, personIds)) {
        if (ep.sensitive && ep.publicText) {
          view = { ...ep, text: ep.publicText, people: [], publicOf: ep.id };
        } else continue;
      }

      const eff = strengthAt(ep, now);
      if (eff < 0.06) continue;
      const kw = overlap(words, keywords(view.text));
      let sem = 0;
      if (qv && Array.isArray(view.emb) && view.emb.length === qv.length) {
        sem = Math.max(0, cosine(qv, view.emb));
      }
      const personBoost =
        view === ep && (ep.people || []).some((p) => personIds.includes(String(p.id ?? p))) ? 0.2 : 0;
      const moodBoost = karma && ep.valence ? Math.abs(karma) * Math.abs(ep.valence) * 0.1 : 0;
      const score = eff * (0.5 + kw * 0.5 + sem * 0.6 + personBoost + moodBoost);
      scored.push({ score, view, ep });
    }

    scored.sort((a, b) => b.score - a.score);
    const picks = scored.slice(0, limit);
    for (const p of picks) {
      p.ep.recalls = (p.ep.recalls || 0) + 1; // 公开版被想起，也加固原记忆
      p.ep.lastRecall = now;
    }
    return picks.map(({ score, view }) => ({ score, episode: view }));
  }

  toJSON() {
    return { episodes: this.episodes };
  }

  static fromJSON(obj, opts = {}) {
    return new MemoryStore({ episodes: obj?.episodes || [], ...opts });
  }
}

const LATIN = /[a-z0-9_]+/g;
const CJK_RUN = /[㐀-䶿一-鿿]+/g;

/**
 * 中英混排的词元：拉丁词整词，中文按二元组切。
 * 中文没有空格，整句当一个词会让“相关”永远算不出来。
 */
export function keywords(s) {
  const out = new Set();
  const text = String(s || '').toLowerCase();
  for (const w of text.match(LATIN) || []) out.add(w);
  for (const run of text.match(CJK_RUN) || []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

/** 重合度按两边词元数的几何平均归一，长句不会因为词多而吃亏。 */
export function overlap(a, b) {
  if (!a?.size || !b?.size) return 0;
  let hit = 0;
  for (const k of a) if (b.has(k)) hit++;
  return hit / Math.sqrt(a.size * b.size);
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
