# Strategy Schema v1

本文件描述攻守计划层的固定结构。

## Phase 规则

- 残局优先：任一方若只剩“车 / 马 / 炮 / 兵”四类中的两类或更少，判为残局。
- 若不是残局，且全局回合数大于 10，判为中局。
- 其余判为开局。

## 顶层字段

- positionAssessment
- moveTier
- attackPlan
- defensePlan

## 字段规则表

1. **positionAssessment.phase**
   - 规则：残局优先按“任一方只剩车马炮兵四类中的两类或更少”判定；若非残局且回合数大于 10，则判为中局，否则为开局。
   - 来源：fen rest(fullmove), board piece families

2. **positionAssessment.recommendedMode**
   - 规则：根据当前行动方视角的评分、王城安全、线路压力与多条强线是否会聚，判断是 attack / convert / defense / balanced。
   - 来源：line1 score, sideEval, palacePressure, convergence

3. **moveTier.***
   - 规则：以当前行动方视角比较第 1 与第 2 选择的分差，生成“几乎必选 / 明显更优 / 优先推荐 / 均可考虑 / 多解局面”等等级。
   - 来源：line1 score, line2 score, sideToMove

4. **attackPlan.***
   - 规则：优势或主动局面下，根据优势来源、火力会聚点、关键运子与后续衔接，输出进攻计划卡。
   - 来源：features, line themes, best/reply lines

5. **defensePlan.***
   - 规则：劣势或受压局面下，根据主要危险、必须先守的底线、可争取的反击点，输出顽强防守计划卡。
   - 来源：features, best/reply lines, king safety

6. **sections.initiative**
   - 规则：在普通讲解卡中引用 moveTier，把“唯一正路 / 明显更优 / 第一第二都能下但第一更顺”等提示写得更像教练。
   - 来源：moveTier
