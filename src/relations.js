// 岸 · 好感层
// 慢变量：天到周级别，按人记账。跟全局 affection 分开。

const DAY = 86400e3;
const RESENTMENT_HALF_LIFE_DAYS = 7;

export const WARMTH_SOFT_CAP = 0.8;
export const WARMTH_CEIL = 0.9;
export const WARMTH_GAIN_DAY = 0.15;
export const WARMTH_LOSS_DAY = 0.2;

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : 0));

export function defaultRelation(id, name = '') {
  return {
    id: String(id),
    name,
    warmth: 0, // 长期好感 -1 ~ 1
    resentment: 0, // 芥蒂 0 ~ 1，只对这个人
    msgs: 0,
    lastSeen: 0,
    lastChanged: 0,
  };
}

/** 芥蒂按半衰期慢慢消 */
export function decayRelation(rel, hours) {
  const k = Math.LN2 / (RESENTMENT_HALF_LIFE_DAYS * 24);
  rel.resentment = Math.max(0, rel.resentment * Math.exp(-k * hours));
  return rel;
}

function dayStr(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 对人的长期好感也是慢变量：所有来源共用每日预算（默认 +0.15 / -0.2），
 * 0.8 以上收益递减、0.9 封顶；负向对称。别让几句好话把关系顶死。
 */
export function nudgeWarmth(
  rel,
  delta,
  {
    now = Date.now(),
    softCap = WARMTH_SOFT_CAP,
    ceil = WARMTH_CEIL,
    gainPerDay = WARMTH_GAIN_DAY,
    lossPerDay = WARMTH_LOSS_DAY,
  } = {}
) {
  if (!rel || !Number.isFinite(Number(delta)) || Number(delta) === 0) return rel;
  const today = dayStr(now);
  if (rel.warmthDay !== today) {
    rel.warmthDay = today;
    rel.warmthGain = 0;
    rel.warmthLoss = 0;
  }
  const current = clamp(rel.warmth ?? 0, -1, 1);
  let d = Number(delta);
  if (d > 0) {
    if (current >= ceil) {
      rel.warmth = current;
      return rel;
    }
    if (current > softCap) d *= 0.25;
    d = Math.min(d, ceil - current);
    const room = Math.max(0, gainPerDay - (Number(rel.warmthGain) || 0));
    d = Math.min(d, room);
    rel.warmthGain = (Number(rel.warmthGain) || 0) + d;
  } else {
    if (current <= -ceil) {
      rel.warmth = current;
      return rel;
    }
    if (current < -softCap) d *= 0.25;
    d = Math.max(d, -ceil - current);
    const room = Math.max(0, lossPerDay - (Number(rel.warmthLoss) || 0));
    d = -Math.min(-d, room);
    rel.warmthLoss = (Number(rel.warmthLoss) || 0) + -d;
  }
  if (d) {
    rel.warmth = clamp(current + d, -1, 1);
    rel.lastChanged = now;
  }
  return rel;
}

/**
 * 一次互动：夸/骂/普通聊天都可以折算成小增量。
 * 好感走每日预算的软顶；芥蒂涨得慢一点、越高越难继续涨；好态度会消掉一点芥蒂。
 */
export function applyRelationEvent(rel, { warmth = 0, resentment = 0, now = Date.now() } = {}) {
  const w = Number(warmth) || 0;
  const r = Number(resentment) || 0;
  if (w) nudgeWarmth(rel, w, { now });
  const cur = clamp(rel.resentment ?? 0);
  if (r > 0) {
    rel.resentment = clamp(cur + r * (1 - 0.5 * cur));
  } else if (r < 0) {
    rel.resentment = clamp(cur + r);
  }
  if (w > 0) rel.resentment = clamp((rel.resentment ?? 0) - w * 0.5);
  rel.msgs = (Number(rel.msgs) || 0) + 1;
  rel.lastSeen = now;
  rel.lastChanged = now;
  return rel;
}

/**
 * 把一次回复的 <state> 隐式增量落到对这个人的长期印象上：
 * - 快变量只轻轻染色 warmth（affection×0.03 + mood×0.015 − grudge×0.05）
 * - 委屈记在这个人头上，不变成对所有人的全局怨气
 */
export function applyStateToRelation(rel, deltas = {}, { now = Date.now() } = {}) {
  if (!rel) return rel;
  const g = Number(deltas.grudge) || 0;
  const a = Number(deltas.affection) || 0;
  const m = Number(deltas.mood) || 0;
  const w = a * 0.03 + m * 0.015 - g * 0.05;
  if (w) nudgeWarmth(rel, w, { now });
  if (g) {
    const cur = clamp(rel.resentment ?? 0);
    rel.resentment = clamp(cur + g * 0.03 * (1 - 0.5 * cur));
  }
  if (a > 0) rel.resentment = clamp((rel.resentment ?? 0) - a * 0.03);
  rel.msgs = (Number(rel.msgs) || 0) + 1;
  rel.lastSeen = now;
  rel.lastChanged = now;
  return rel;
}

/** 对眼前这个人的态度：先看芥蒂，再看好感；好感能抵消一部分芥蒂 */
export function relationAttitude(rel) {
  if (!rel) return '平常';
  const res = Math.max(0, (Number(rel.resentment) || 0) - Math.max(0, Number(rel.warmth) || 0));
  if (res > 0.35) return '心里有芥蒂';
  if (rel.warmth > 0.5) return '亲近';
  if (rel.warmth < -0.3) return '不太想理';
  return '平常';
}
