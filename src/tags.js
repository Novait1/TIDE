// 隐藏标记解析：官方账号模型的指令跟随不稳定，这里按“宁可少解析，也不能崩”写。
// 永远返回 { text, deltas, memories }，deltas 缺省全 0。

const KEYS = ['mood', 'clingy', 'grudge', 'affection', 'energy', 'hunger', 'thirst'];

function zeroDeltas() {
  return Object.fromEntries(KEYS.map((k) => [k, 0]));
}

/**
 * 去 AI 腔兜底：清掉模型偶尔漏出来的 Markdown 排版和助手套话。
 * 只做轻量替换，不碰正常聊天内容。
 */
export function humanizeText(text) {
  return String(text || '')
    .replace(/^\s*```[a-z]*\s*$/gim, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/作为一个(?:AI|人工智能|语言模型)[，,、：:\s]*/gi, '')
    .replace(/希望(?:这)?能?帮(?:到|助到?)你[。!！~～]*/g, '')
    .replace(/希望对你有帮助[。!！~～]*/g, '')
    .replace(/如果你还有其他(?:问题|需要)[^。\n]*[。]?/g, '')
    .replace(/总的来说[，,]\s*/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function attr(attrs, key) {
  const re = new RegExp(
    `${key}\\s*(?:=|＝|:)\\s*(?:"([^"]*)"|“([^”]*)”|'([^']*)'|‘([^’]*)’|([^\\s/>]+))`,
    'i'
  );
  const m = String(attrs || '').match(re);
  if (!m) return '';
  return String(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
}

function numAttr(attrs, key) {
  const raw = attr(attrs, key);
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-3, Math.min(3, n));
}

export function parseTideReply(input) {
  const src = typeof input === 'string' ? input : String(input ?? '');
  const out = { text: src, deltas: zeroDeltas(), memories: [], skip: false };
  if (!src) return out;

  try {
    let text = src;
    // <skip/>：模型选择不回（群聊里尤其有用），正文应当留空
    const skipRe = /<\s*skip\b[^>]*\/?>/gi;
    if (/<\s*skip\b/i.test(text)) out.skip = true;
    text = text.replace(skipRe, '');
    text = text.replace(/<\s*skip\b[\s\S]*$/i, '');
    const stateRe = /<\s*state\b([^>]*?)(?:\/\s*>|>)/gi;
    let m;
    let foundState = false;
    while ((m = stateRe.exec(src))) {
      foundState = true;
      for (const k of KEYS) out.deltas[k] = numAttr(m[1], k);
    }
    if (foundState) text = text.replace(stateRe, '');
    else {
      // 没有闭合的 <state ...：能读到多少属性就读多少，再把半截标签丢掉
      const dangling = src.match(/<\s*state\b([\s\S]*)$/i);
      if (dangling) {
        for (const k of KEYS) out.deltas[k] = numAttr(dangling[1], k);
      }
    }
    text = text.replace(/<\s*state\b[\s\S]*$/i, '');

    const rememberRe = /<\s*remember\b([^>]*)>([\s\S]*?)<\s*\/\s*remember\s*>/gi;
    let r;
    while ((r = rememberRe.exec(src))) {
      const body = String(r[2] || '').trim();
      if (body.length < 4) continue;
      out.memories.push({
        text: body.slice(0, 200),
        who: attr(r[1], 'who'),
        feel: attr(r[1], 'feel'),
        importance: Math.max(1, Math.min(5, Number(attr(r[1], 'weight')) || 3)),
        publicText: attr(r[1], 'public'),
        impression: attr(r[1], 'impression'),
      });
      if (out.memories.length >= 3) break;
    }
    if (out.memories.length) text = text.replace(rememberRe, '');
    // 没闭合的 remember 同样丢掉到结尾
    text = text.replace(/<\s*remember\b[\s\S]*$/i, '');
    // 残留的闭合标签
    text = text.replace(/<\s*\/\s*(?:state|remember)\s*>/gi, '');

    // 模型常把标签包在代码块里，清掉只剩 ``` 的空行
    out.text = humanizeText(text.replace(/\n{3,}/g, '\n\n')).trim();
  } catch {
    // 兜底：解析器自己出错时，至少把成对的标签去掉，保住正文
    out.text = src
      .replace(/<\s*(?:state|remember|skip)\b[^>\n]*\/?>/gi, '')
      .replace(/<\s*\/\s*(?:state|remember)\s*>/gi, '')
      .trim();
    out.deltas = zeroDeltas();
    out.memories = [];
    out.skip = /<\s*skip\b/i.test(src);
  }
  return out;
}

export function hasAnyDelta(deltas) {
  return KEYS.some((k) => Number(deltas?.[k]));
}
