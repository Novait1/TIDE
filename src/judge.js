// 海底 · 夜间分级判断
// 硬保档（零算力）：重要度 ≥4、被想起过、敏感、挂着没了结的事——不进判断。
// 低档（零算力）：其余普通记忆交给强度和容量上限自然淘汰，不另设硬删。
// 只有边界档（重要度 2~3、从没被想起、3~14 天）每晚打包问一次模型，一批最多 60 条。
//
// 这里只提供纯函数，不绑定 LLM 或存储：
//   candidates = tierCandidates(store.episodes, { now, ownerIds })
//   reply = await llm(buildTierPrompt(candidates))
//   applyTierJudgement(candidates, parseTierReply(reply), { now })

import { keywords, overlap } from './memory.js';

const DAY = 86400e3;

export const JUDGE_MIN_DAYS = 3;
export const JUDGE_MAX_DAYS = 14;
export const JUDGE_BATCH = 60;
/** 大批量时最多忘掉的比例：一次判太多通常说明模型在瞎答。 */
export const JUDGE_MAX_FORGET_RATIO = 0.6;

const loopText = (l) => (typeof l === 'string' ? l : String(l?.text ?? ''));

function tiedToLoop(ep, loops) {
  if (!loops.length) return false;
  const k = keywords(ep.text);
  return loops.some((l) => overlap(keywords(loopText(l)), k) >= 0.45);
}

/**
 * 挑出可以交给模型分级判断的边界记忆。
 * @param {Array} episodes      全部记忆
 * @param {object} opts
 * @param {number} opts.now
 * @param {Array}  opts.ownerIds 自己人的 id；涉及他们的记忆一律硬保
 * @param {Array}  opts.ownerNames 自己人的昵称（可从 people 里自动补）
 * @param {Array}  opts.loops   没了结的事（字符串或 { text }），相关记忆硬保
 */
export function tierCandidates(
  episodes = [],
  {
    now = Date.now(),
    ownerIds = [],
    ownerNames = [],
    loops = [],
    minDays = JUDGE_MIN_DAYS,
    maxDays = JUDGE_MAX_DAYS,
    batch = JUDGE_BATCH,
  } = {}
) {
  const ids = new Set((ownerIds || []).map(String));
  const names = new Set((ownerNames || []).filter(Boolean));
  for (const ep of episodes) {
    for (const p of ep?.people || []) {
      if (p?.name && ids.has(String(p.id))) names.add(p.name);
    }
  }
  const involvesOwner = (ep) => {
    if ((ep.people || []).some((p) => ids.has(String(p.id)) || names.has(p.name))) return true;
    return [...names].some((n) => n && ep.text.includes(n));
  };
  const loopList = (loops || []).map(loopText).filter(Boolean);

  return episodes
    .filter((ep) => {
      if (!ep?.text || ep.invalid || ep.supersededBy) return false;
      if (ep.sensitive) return false;
      // 带着暖意/开心的记忆不进判断：被夸、被想念、好笑的事都该留着
      if ((Number(ep.valence) || 0) >= 0.3) return false;
      if (ep.tierJudgedAt) return false;
      // 终端会话之类只对主人可见的共同经历，宁可留着
      if (ep.source === 'terminal' || ep.scope === 'terminal') return false;
      if (involvesOwner(ep)) return false;
      const imp = Math.max(1, Math.min(5, Number(ep.importance) || 2));
      if (imp < 2 || imp > 3) return false;
      if ((Number(ep.recalls) || 0) > 0 || (Number(ep.reinforces) || 0) > 0) return false;
      if (tiedToLoop(ep, loopList)) return false;
      const age = (now - (ep.at || now)) / DAY;
      return age > minDays && age <= maxDays;
    })
    .sort((a, b) => (a.at || 0) - (b.at || 0))
    .slice(0, batch);
}

/** 拼给模型的判断提示；candidates 应是 tierCandidates 的返回值。 */
export function buildTierPrompt(candidates, { minDays = JUDGE_MIN_DAYS, maxDays = JUDGE_MAX_DAYS } = {}) {
  return [
    `你在替这个号的主人翻旧记忆。下面这些是 ${minDays}~${maxDays} 天前记下的普通事，一直没被想起来过。`,
    '只挑“纯闲聊、一次性的寒暄、已经办完的临时事务”这类真的不用留的。',
    '拿不准就留着。涉及这个号主人的、人和人之间的约定、你自己的成长、系统怎么定的，一律留着；',
    '别人对这个号表达喜欢、想念、感谢的，也留着。',
    '不要因为“不够重要”就删，普通的小事、好笑的小事也可以留。',
    '只输出 JSON，不要别的内容：{"forget":[编号,...]}；一条都不删就 {"forget":[]}。',
    '编号只填下面的序号，不要解释。',
    '',
    '【这几条】',
    ...candidates.map(
      (ep, i) => `${i + 1}. ${ep.feel ? `[${ep.feel}] ` : ''}${ep.text}`
    ),
  ].join('\n');
}

/** 从模型回复里宽松地取出遗忘编号；拿不到 JSON 时返回 null。 */
export function parseTierReply(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    return Array.isArray(obj?.forget) ? obj.forget : null;
  } catch {
    return null;
  }
}

/**
 * 应用判断结果。编号是 1 起的序号，对应 candidates 的顺序。
 * 大批量（≥10 条）一次最多忘掉 maxForgetRatio；剩下的标 tierJudgedAt，不再重复判。
 */
export function applyTierJudgement(
  candidates = [],
  forget = [],
  { now = Date.now(), maxForgetRatio = JUDGE_MAX_FORGET_RATIO, markJudged = true } = {}
) {
  const wanted = [];
  for (const n of Array.isArray(forget) ? forget : []) {
    const i = Number(n);
    if (Number.isInteger(i) && i >= 1 && i <= candidates.length) wanted.push(i - 1);
  }
  const cap =
    candidates.length >= 10
      ? Math.floor(candidates.length * maxForgetRatio)
      : candidates.length;
  const picked = [...new Set(wanted)].sort((a, b) => a - b).slice(0, cap);

  let forgot = 0;
  for (const i of picked) {
    const ep = candidates[i];
    if (!ep || ep.invalid) continue;
    ep.invalid = true;
    ep.invalidAt = now;
    ep.invalidReason = 'nightly-tier';
    forgot++;
  }
  if (markJudged) for (const ep of candidates) if (!ep.invalid) ep.tierJudgedAt = now;
  return { considered: candidates.length, forgot, wanted: wanted.length, capped: wanted.length > cap };
}
