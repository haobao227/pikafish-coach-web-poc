# 讲解字段 Schema 与生成规则（coach_explanation_v1）

这版讲解分成两层：

1. **规则层** 先从引擎结果里抽取“目的 / 先手点 / 不走会 / 风险 / 后续 / 对手常见 1/2”等字段。
2. **LLM 层** 只负责把这些字段润色成更像教练的话，不能凭空发明棋理。

## 顶层字段

| 字段 | 说明 |
|---|---|
| version | Schema 版本号 |
| headline | 本手标题，适合 UI 直接显示 |
| summary | 一句话总结 |
| move | 推荐走法信息 |
| evaluation | 引擎评分与分差 |
| sections | 固定栏目 |
| keywords | 短标签 |
| evidence | 证据线，用于调试与校验 |

## 字段生成规则表

| 字段 | 来源 | 规则 |
|---|---|---|
| headline | bestmoveCn, purposeTag | 由 bestmove 中文记谱 + 目的短语组成，控制在 22 字内，适合作为回合标题。 |
| summary | purposeTag, scoreGap, mainLine | 用一句人话概括本手核心价值，优先写“先做什么，再图什么”。 |
| sections.purpose | move shape, moved piece, capture fact | 根据吃子 / 调线 / 压进 / 补位 / 挺兵等标签生成“目的”。 |
| sections.initiative | line1 score, line2 score | 根据第一候选与第二候选分差，判断是否为明显先手点、顺手先手点或稳健手。 |
| sections.ifNotPlay | line2 first move, score gap, line2 pv | 用第二候选或自然缓手构造反事实比较，说明“不走会失去什么”。 |
| sections.risk | capture fact, moved piece type, move distance | 根据本手是否直接得子、是否深入前线、是否偏保守，提示本手代价与后续要求。 |
| sections.followUp | main pv | 从主线的第 2~4 手抽取“对手应对 + 我方衔接”，写成下一步计划。 |
| sections.opponentCommon | reply analysis after bestmove | 在最佳着法落子后的局面再次分析，取对手 MultiPV 前两条作为“对手常见 1/2”。 |
| keywords | purposeTag, initiativeLevel, riskTag | 按标签输出 3~6 个短词，供 UI 作为讲解脉络与后续筛选。 |
| evidence.* | line1 pvCn, line2 pvCn, reply pvCn | 保留主线、反事实线、对手应对线，用于调试和校验讲解是否飘。 |

## 固定栏目说明

- **目的**：这步本手到底想达到什么。
- **先手点**：为什么现在要走，而不是以后再走。
- **不走会**：用第 2 候选或缓手做反事实比较。
- **风险**：这步的代价、后续要求、潜在反击点。
- **后续**：主线第 2~4 手里最值得教给用户的衔接。
- **对手常见 1/2**：在最佳着法落子后的局面再次分析，对手前两条应对。

## API

- `GET /api/explanation_schema` 可直接返回 Schema 与规则表。
- `POST /api/analyze_and_explain` 会返回 `explanation.card`，前端按固定栏目渲染。