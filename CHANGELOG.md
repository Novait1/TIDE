# Changelog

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
