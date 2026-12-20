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
      if (ep.invalid || ep.supersededBy) continue;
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

  /**
   * 忘掉匹配到的记忆（标记 invalid，不再召回；不直接删除，便于审计）。
   * allow(ep) 用来限制可被忘掉的范围（例如只允许本人视角内的记忆）。
   */
  forget({ query, limit = 3, allow = null, now = Date.now() } = {}) {
    const hits = matchEpisodes(this.episodes, query, Math.max(limit * 3, 12))
      .filter((ep) => (typeof allow === 'function' ? allow(ep) : true))
      .slice(0, limit);
    for (const ep of hits) {
      ep.invalid = true;
      ep.invalidAt = now;
      ep.invalidReason = String(query || '').slice(0, 40);
    }
    return hits;
  }

  /**
   * 更正记忆：把匹配到的旧记忆标为 superseded，并写入一条更正后的新记忆。
   * allow(ep) 同 forget，用来防止跨人/越权改记忆。
   */
  correct({ query, correction, key = '', allow = null, now = Date.now() } = {}) {
    const text = String(correction || '').trim();
    if (!text) return { old: [], ep: null };
    const hits = matchEpisodes(this.episodes, query, 9)
      .filter((ep) => (typeof allow === 'function' ? allow(ep) : true))
      .slice(0, 3);
    if (!hits.length) return { old: [], ep: null };
    const base = hits[0];
    const ep = createEpisode({
      text,
      scope: base.scope || key || '',
      people: base.people || [],
      feel: base.feel || '',
      importance: Math.max(4, Number(base.importance) || 2),
      sensitive: base.sensitive ?? false,
      publicText: base.publicText || '',
      source: 'correction',
      at: now,
    });
    for (const old of hits) {
      old.supersededBy = ep.id;
      old.supersededAt = now;
    }
    this.add(ep, { now });
    return { old: hits, ep };
  }

  toJSON() {
    return { episodes: this.episodes };
  }

  static fromJSON(obj, opts = {}) {
    return new MemoryStore({ episodes: obj?.episodes || [], ...opts });
  }
}

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, '');
}

/** 按关键词/包含关系匹配记忆（给忘掉、更正用） */
export function matchEpisodes(episodes, query, limit = 3) {
  const q = String(query || '').trim();
  if (!q) return [];
  const qn = normalize(q);
  const qk = keywords(q);
  return (episodes || [])
    .filter((ep) => ep?.text && !ep.invalid && !ep.supersededBy)
    .map((ep) => {
      const tn = normalize(ep.text);
      let s = overlap(keywords(ep.text), qk);
      if (tn === qn) s += 0.8;
      else if (qn.length >= 2 && (tn.includes(qn) || qn.includes(tn))) s += 0.5;
      return { ep, s };
    })
    .filter((x) => x.s >= 0.35)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.ep);
}

/**
 * 主动消息 / 回想用：和某人还搁着、没了结的事。
 * loops 是调用方传入的列表，每项形如 { text, at, with: { id, name } }。
 */
export function recentLoops(
  loops = [],
  { forId = '', name = '', limit = 5, now = Date.now(), maxAgeMs = 21 * DAY } = {}
) {
  const id = String(forId || '');
  const nm = String(name || '');
  return (Array.isArray(loops) ? loops : [])
    .filter((l) => l && l.text && now - (l.at || now) < maxAgeMs)
    .filter((l) => {
      if (!id && !nm) return true;
      const w = l.with || {};
      if (id && String(w.id || '') === id) return true;
      if (nm && w.name && (String(w.name) === nm || String(l.text).includes(nm))) return true;
      return false;
    })
    .sort((a, b) => (b.at || 0) - (a.at || 0))
    .slice(0, limit)
    .map((l) => String(l.text || '').slice(0, 120));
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
