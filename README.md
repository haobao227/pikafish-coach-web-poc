# Pikafish Coach Web PoC（网页版）

目标：用最小可跑的代码，验证一条完整链路：

> **Pikafish（UCI 分析） → 取 bestmove + MultiPV → 用 AI/规则 解释“为什么这么走” → 网页展示**

这版已经接入 `xiangqi.js`，前端落子会做合法性校验，FEN 也统一走 `xiangqi.js` 的 `r / b` 轮次格式；服务端会自动转换成 Pikafish 需要的 `w / b`。`xiangqi.js` 官方说明里就明确支持走法生成、合法性校验、将军/将死检测等能力。

---

## 0. 你需要准备什么

### 必备
1. **Node.js 18+**（推荐 18 / 20 / 22）
2. **Pikafish 引擎可执行文件**
   - Windows：`pikafish.exe`
   - macOS / Linux：`pikafish`
3. **NNUE 权重文件**：`pikafish.nnue`

### 可选（让“讲解”更像人类教练）
4. 一个 **OpenAI-Compatible** 的 LLM API（只要支持 `/v1/chat/completions` 即可）
   - 推荐统一使用：`LLM_BASE_URL / LLM_API_KEY / LLM_MODEL`
   - 也兼容：`KIMI_* / MOONSHOT_* / GEMINI_* / OPENAI_*`

---

## 1. 放置引擎与权重文件

把文件放到本项目根目录的 `engine/` 里：

```text
engine/
  pikafish(.exe)
  pikafish.nnue
```

如果你不想放这里，也可以在 `.env` 里填绝对路径。

---

## 2. 安装与运行

### 2.1 安装依赖
```bash
npm install
```

### 2.2 配置环境变量
复制模板：

```bash
# macOS / Linux
cp .env.example .env
```

Windows 可以手动复制一份 `.env.example` 并改名为 `.env`。

然后编辑 `.env`：

```env
PIKAFISH_PATH=./engine/pikafish.exe
PIKAFISH_EVALFILE=./engine/pikafish.nnue
PIKAFISH_THREADS=4
PIKAFISH_HASH=256
```

### 2.3 Kimi 配法
如果你想直接用 Kimi，可以只填这组别名，服务端会自动识别：

```env
KIMI_BASE_URL=https://api.moonshot.cn/v1
KIMI_API_KEY=your_kimi_key
KIMI_DEFAULT_MODEL=kimi-k2-turbo-preview
```

当然也可以显式对齐成统一字段：

```env
LLM_BASE_URL=https://api.moonshot.cn/v1
LLM_API_KEY=your_kimi_key
LLM_MODEL=kimi-k2-turbo-preview
```

### 2.4 Gemini 预留位
这版代码已经兼容 `GEMINI_BASE_URL / GEMINI_API_KEY / GEMINI_MODEL` 这组字段，但前提是你提供的是 **OpenAI-Compatible** 入口。如果你后面走兼容网关，就直接填：

```env
GEMINI_BASE_URL=...
GEMINI_API_KEY=...
GEMINI_MODEL=...
```

### 2.5 启动
```bash
npm start
```

打开：
- `http://localhost:5173`

---

## 3. 页面怎么用

- 左侧：棋盘，点选走子，**已由 `xiangqi.js` 做合法性校验**
- 中间：FEN 输入框，可直接粘贴 `xiangqi.js` 风格的 FEN
- 右侧：Pikafish MultiPV 分析与讲解

推荐流程：
1. 粘贴一个局面 FEN
2. 点 **分析 + 讲解**
3. 看 `bestmove` 与 MultiPV
4. 点 **走引擎推荐** 把 `bestmove` 落到棋盘，再继续下一轮

`xiangqi.js` 官方 README 展示了 `.move()`、`.fen()`、`.undo()`、`.validate_fen()` 等接口，正好覆盖这版 PoC 的核心前端需求。

---

## 4. 这次改了什么

### 已接入 `xiangqi.js`
- 前端不再自己“裸搬棋子”了
- 走子改成 `game.move(iccs)` 驱动
- FEN 改成由 `game.fen()` 输出
- 加载 FEN 时用 `validate_fen()` 先校验
- 悔棋改成 `game.undo()`

### 服务端新增 FEN 轮次自动转换
- 前端 / 用户输入：`r / b`
- 发给 Pikafish 前：自动转成 `w / b`
- 讲解层：同时兼容 `r / b` 与 `w / b`

### LLM 字段兼容增强
- 优先读取：`LLM_*`
- 向下兼容：`KIMI_* / MOONSHOT_* / GEMINI_* / OPENAI_*`

---

## 5. 常见问题排查

### 5.1 `xiangqi.js 未加载`
检查：
- `public/vendor/xiangqi.min.js` 是否存在
- `index.html` 是否先加载了该脚本再加载 `app.js`

### 5.2 找不到 Pikafish 引擎
检查：
- `engine/` 目录里有没有 `pikafish` 或 `pikafish.exe`
- `.env` 的 `PIKAFISH_PATH` 是否正确

### 5.3 找不到 `pikafish.nnue`
检查：
- `engine/` 目录里是否有 `pikafish.nnue`
- `.env` 的 `PIKAFISH_EVALFILE` 是否正确

### 5.4 能分析但讲解还是“规则版”
说明：
- 没配 LLM，或
- LLM 请求失败，或
- `BASE_URL / API_KEY / MODEL` 三项里缺一项

---

## 6. 下一步建议

第一版思路验证完后，最值得继续补的是这三块：

1. **将军 / 吃子 / 解将标签化**
   - 把 `bestmove` 落子前后再喂一层规则特征
   - LLM 解释会更稳

2. **bestmove vs 次优手 的差异解释**
   - 现在 MultiPV 已经有了
   - 下一步就差把“为什么第二手不如第一手”讲清楚

3. **局面连续复盘**
   - 一盘棋逐手分析
   - 自动找“最大失误点”并输出训练建议

---

## 7. 参考

- `xiangqi.js` 官方仓库说明了它支持走法生成、合法性校验、FEN 校验与撤销等 API，也明确建议与 `xiangqiboard.js` 一类 UI 棋盘组件配合使用。
- Pikafish 的 UCI 命令支持 `position fen ...`、`setoption name MultiPV value N`、`setoption name EvalFile value ...`、`go depth ... / go movetime ...`，正好用于本项目的分析链路。
