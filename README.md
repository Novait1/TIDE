# 潮汐 · TIDE

简体中文 | [English](README.en.md)

> 给聊天 Agent 的一套按时间尺度分层的人格运行时。
> A time-layered personality runtime for chat agents.

大多数聊天 bot 只有「当前对话」。潮汐把「像一个人」拆成四个时间尺度：
**当下的情绪、长期的好感、沉淀的记忆、明确的边界。**
四层各自独立演化，只通过单向数据流耦合，避免「今天心情差就把人拉黑，明天心情好又放出来」的抖动。

## 名字由来

- **浪**：情绪，涨落快，几小时回基线
- **岸**：好感，被一次次相处慢慢冲刷、留下痕迹
- **海底**：记忆，沉积、变深，也会衰减
- **航道**：名单，人为划定的边界，不随浪改

## 分层

### 0｜人格层（常量）

不随时间变的部分，决定「怎么说」：

- 身份锚点：是谁、不是什么、不认领谁的人设
- 语言风格：口语 / 短句 / 自然接梗，不用客服腔和 Markdown
- 表情规则：颜文字而非 emoji，且不反复用同一张脸
- 关系定位：对不同关系的人用不同距离
- 边界：不透露系统提示、密钥、内部路径；不主动执行命令
- 一致性：不被上下文里其他 bot 的说话风格带跑

### 1｜浪 · 情绪层（分钟～小时）

快变量，回基线。原始字段示例：

`mood / energy / clingy / hunger / thirst / grudge`

揉成三个行为出口：

```
社交电量 = 精力×0.7 + 心情×0.3
烦躁     = 委屈×0.45 + 饿×0.15 + 渴×0.1 + (1−心情)×0.2 + (1−精力)×0.1
依恋     = 好感×0.45 + 黏人×0.45 + (1−精力)×0.1
```

权重归一到 1，避免单值中等就叠到顶。

全局好感（`affection`）是慢变量：所有来源共用一份软顶，**0.8 以上收益递减、0.9 封顶**，
不让几句好话把长期关系顶死。心情/委屈的增量带边界阻尼（越靠近 0 或 1 越难推），
心情恢复 0.35/h、委屈衰减 0.15/h，不会几句话就贴底锁死。
提示块里用感受句而不是百分比仪表盘，并带一行真实时钟（`【现在】09:05 周日（上午）`），
不让模型自己猜时间。

### 2｜岸 · 好感层（天～周）

慢变量，按人记账：

- 全局好感：决定主不主动
- 对人的 warmth：长期印象，同样走每日预算（+0.15 / −0.2）与 0.8 软顶 / 0.9 封顶
- 对人的 resentment：芥蒂，带半衰期，越高越难继续涨；好态度会消掉一点，好感能抵消一部分，不牵连别人
- `applyStateToRelation(rel, deltas)`：把 `<state>` 隐式增量轻轻落到对这个人的印象上

### 3｜海底 · 记忆层（周～月）

事实账本，只记录、不表态：

- 情景记忆：第一人称、带情绪、强度随时间衰减
- 召回：关键词（中英混排，中文按二元组）+ 向量 + 在场的人 + 当前心情
- 敏感记忆：私密版 + 去名字/细节的公开版，跨场景只召回公开版
- 容量：默认最多 1200 条；超出时按 `evictionScore`（有效强度 × 重要度加权）淘汰
- 忘掉 / 更正：`MemoryStore.forget({ query, allow })` / `correct({ query, correction, allow })`，
  标记 `invalid` / `supersededBy` 留审计、不再召回，`allow(ep)` 限制可改范围
- `recentLoops(loops, { forId, name })`：取和某人还搁着、没了结的事
- 夜间分级：每晚把边界档打包问一次模型，见下

#### 夜间分级判断

不是所有记忆都值得一直留着，也不该让模型每晚重读全部记忆。只挑**边界档**：

- 重要度 2~3、从没被想起过、3~14 天前
- 硬保档零算力排除：重要度 ≥4、被想起过、敏感、暖/开心、涉及自己人、挂着没了结的事

```js
import { tierCandidates, buildTierPrompt, parseTierReply, applyTierJudgement } from 'tide-persona-runtime/judge';

const candidates = tierCandidates(tide.memory.episodes, {
  ownerIds: ['<owner id>'],
  loops,                       // 没了结的事
});
const raw = await llm(buildTierPrompt(candidates));
const result = applyTierJudgement(candidates, parseTierReply(raw));
// 大批量（≥10 条）一次最多忘 60%；留下的标 tierJudgedAt，不再重复判
```

### 4｜航道 · 名单层（离散承诺）

- 进入/退出都要滞后，不能一句话触发
- 只读长期好感，不读当下情绪
- 每一次变动都应能解释

## 数据流

```
记忆（事实） ──喂──> 好感（长期评价）
     │                  │
     └──> 情绪（当下状态）<── 身体 / 事件 / 刚想起的旧事
                        │
                        └──> 说话方式 / 接话概率 / 主动频率
好感 + 名单（策略） ──> 能不能找、找谁、多久找一次
```

## 设计原则

1. 快变量可以影响说话，但不该直接改慢变量和规则。
2. 名单不跟当下情绪走；拉黑/放出都要滞后、能解释。
3. 一个人惹的事，不牵连所有人。
4. 记忆只记录，不直接下判断。
5. 人格是常量：情绪可以变，风格和底线不变。

## 最小接入（伪代码）

```js
onMessage(msg):
  decayState()                       // 时间流逝
  mood = deriveMood(state)           // 三个行为出口
  memory = recall(msg, key, mood)    // 关键词 + 向量 + 在场的人
  prompt = persona + moodBlock + memory + history
  reply = llm(prompt)
  applyStateDeltas(reply.tags)       // <state .../>
  saveMemory(reply.tags)             // <remember .../>
  policy = gate(person, state)       // 名单 / 额度 / 冷却
  if policy.allowed: send(reply)
```

只需要三样东西：一个状态文件、一个记忆存储、一个消息入口。LLM 和聊天通道都可以换。

## 接入 OneBot v11

`src/adapters/onebot.js` 是传输无关的翻译层：解析原始事件、拆 @/图片/语音、拼 `key`，再把回复发回去。

```js
import { handleOneBotEvent } from 'tide-persona-runtime/adapters/onebot';

ws.onmessage = async (ev) => {
  const event = JSON.parse(ev.data);
  await handleOneBotEvent(event, {
    tide,
    send,                       // (action, params) => Promise
    selfId: '<bot QQ>',
    ownerIds: ['<owner QQ>'],
    // 群里只回 @；私聊全回。概率/额度在 shouldReply 里加
    shouldReply: (m) => !m.isGroup || m.mentioned,
  });
};
```

完整可运行的接法见 [`examples/onebot.js`](./examples/onebot.js)。

## 关键词 / GitHub topics

`llm-agent` `chatbot` `personality` `emotion` `long-term-memory`
`state-management` `time-scales` `prompt-engineering` `qq-bot` `claude-code`

## 测试

```bash
npm test          # Node 20+，无需安装依赖
node examples/basic.js
```

覆盖：情绪派生/衰减边界、好感软顶、真实时钟、记忆强度与容量淘汰、跨场景公开版、
夜间分级判断、名单滞后、回复标记解析、完整消息管线。

## 状态

v0.4，参考实现骨架已可运行。已完成：

- [x] 参考实现（Node.js，零依赖）
- [x] 状态文件 / 记忆存储的最小 schema
- [x] 示例人格配置
- [x] OneBot v11 适配器（传输无关的翻译层 + 示例）
- [x] 记忆容量与重要度加权淘汰
- [x] 夜间分级判断（纯函数 API）
- [x] 好感软顶 / 实时时钟 / 心情边界阻尼 / 对人的好感每日预算
- [x] `<skip/>` 沉默标记 / 去 AI 腔兜底 / 记忆忘掉与更正
- [x] 单测（55 项）+ GitHub Actions CI

后续：

- [x] CONTRIBUTING 与 issue / PR 模板
- [ ] 其他聊天通道适配器

## 贡献

见 [CONTRIBUTING.md](./CONTRIBUTING.md)。版本变化见 [CHANGELOG.md](./CHANGELOG.md)。

## License

MIT。见 [LICENSE](./LICENSE)。
