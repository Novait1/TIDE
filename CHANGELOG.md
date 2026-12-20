# Changelog

## 0.4.0 — 2026-12-20

### Added

- 对人的长期好感慢变量 `nudgeWarmth`：所有来源共用每日预算（+0.15 / −0.2），
  0.8 以上收益递减、0.9 封顶（负向对称）。`applyStateToRelation` 把 `<state>` 隐式增量
  轻轻落到对这个人的 warmth / 芥蒂上，委屈不再变成对所有人的怨气。
- `recentLoops(loops, { forId, name, limit })`：取和某人还搁着、没了结的事（21 天内，按时间倒序）。
- `MemoryStore.forget({ query, limit, allow })` / `correct(...)`：忘掉与更正记忆，
  标 `invalid` / `supersededBy` 留审计、不再召回；`allow(ep)` 限制可改范围。
- `<skip/>` 隐藏标记：`parseTideReply` / `parseTags` 返回 `skip`，OneBot 适配器收到后不发送。
- `humanizeText`：去 AI 腔兜底，清掉 Markdown 排版和助手套话；解析回复时自动应用。

### Changed

- 心情/委屈增量加边界阻尼：越靠近 0 或 1 越难推（`dist²`），不会几句 `-1` 就钉死在边界。
- 心情恢复 0.16 → 0.35/h，委屈衰减 0.07 → 0.15/h；芥蒂越高涨得越慢，好态度会消掉一点，
  好感能抵消一部分芥蒂（`relationAttitude` 与提示块口径一致）。
- 情绪提示块去掉百分比仪表盘，改感受句；补一句「普通聊天 `<state>` 填 0，别因为心情差继续扣分」。
- 单测从 39 项增加到 55 项（新增 `test/relations.test.js`）。

## 0.3.0 — 2026-11-15

### Added

- 记忆容量上限（默认 1200）与重要度加权淘汰 `evictionScore`：老账不会挤掉新发生的重要事。
- 夜间分级判断：`tierCandidates` / `buildTierPrompt` / `parseTierReply` / `applyTierJudgement`。
  只把 3~14 天、重要度 2~3、从没被想起的边界记忆交给模型；敏感、暖记忆、涉及自己人、挂着没了结的事一律硬保。
- 全局好感软顶：0.8 以上收益递减，0.9 封顶（`nudgeAffection`）。
- `clockLine`：提示里带真实时间、星期和时段，避免模型自己猜成深夜。
- 中文词元改为二元组切分；长句也能算出相关度。

### Changed

- 隐藏标记解析统一到 `src/tags.js`：单引号、全角等号、未闭合标签、代码块包裹都有兜底；`parseTags` 保持旧 API。
- 单测从 25 项增加到 39 项。

## 0.2.0 — 2026-11-03

### Added

- OneBot v11 适配器：传输无关的事件解析与回复发送
- `examples/onebot.js` WebSocket 接入示例
- CONTRIBUTING、issue / PR 模板
- 跨场景敏感记忆召回公开版（`publicText`）的行为与测试

### Changed

- 单测从 18 项增加到 25 项
- `package.json` 增加 `relations` 与 `adapters/onebot` 导出

## 0.1.0 — 2026-11-03

### Added

- 四层人格运行时骨架：人格 / 情绪 / 好感 / 记忆 / 名单
- Node.js 零依赖参考实现
- JSON Schema、示例人格、可运行 demo
- 18 项单测 + GitHub Actions CI
