const XiangqiCtor = window.Xiangqi?.Xiangqi || window.Xiangqi;
if (!XiangqiCtor) {
  throw new Error('xiangqi.js 未加载，请检查 public/vendor/xiangqi.min.js');
}

const START_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r - - 0 1';
const FILES = ['a','b','c','d','e','f','g','h','i'];

const game = new XiangqiCtor();

function pieceColor(pieceChar) {
  if (!pieceChar) return null;
  return pieceChar === pieceChar.toUpperCase() ? 'r' : 'b';
}

function pieceGlyph(pieceChar) {
  if (!pieceChar) return '';
  const color = pieceColor(pieceChar);
  const t = pieceChar.toLowerCase();
  const red = { k:'帅', a:'仕', b:'相', n:'马', r:'车', c:'炮', p:'兵' };
  const black = { k:'将', a:'士', b:'象', n:'马', r:'车', c:'炮', p:'卒' };
  return (color === 'r' ? red[t] : black[t]) || pieceChar;
}

function pieceCharFromBoardEntry(entry) {
  if (!entry) return null;
  return entry.color === 'r' ? entry.type.toUpperCase() : entry.type.toLowerCase();
}

function boardMapFromGame() {
  const rows = game.board();
  const board = {};
  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const rank = 9 - rowIdx;
    const row = rows[rowIdx] || [];
    for (let fileIdx = 0; fileIdx < row.length; fileIdx++) {
      const entry = row[fileIdx];
      if (!entry) continue;
      board[`${FILES[fileIdx]}${rank}`] = pieceCharFromBoardEntry(entry);
    }
  }
  return board;
}

function getPieceAtSquare(square) {
  return boardMapFromGame()[square] || null;
}

const state = {
  selected: null,
  lastMove: null,
  analysis: null,
};

const el = {
  board: document.getElementById('board'),
  fenInput: document.getElementById('fenInput'),
  fenShort: document.getElementById('fenShort'),
  turnText: document.getElementById('turnText'),
  btnStart: document.getElementById('btnStart'),
  btnUndo: document.getElementById('btnUndo'),
  btnApplyBest: document.getElementById('btnApplyBest'),
  btnLoadFen: document.getElementById('btnLoadFen'),
  btnAnalyze: document.getElementById('btnAnalyze'),
  depthInput: document.getElementById('depthInput'),
  multiPvInput: document.getElementById('multiPvInput'),
  analysisBox: document.getElementById('analysisBox'),
  analysisMeta: document.getElementById('analysisMeta'),
  explainBox: document.getElementById('explainBox'),
  healthDot: document.getElementById('healthDot'),
  healthText: document.getElementById('healthText'),
};

function setHealth(ok, text) {
  if (ok) {
    el.healthDot.classList.add('ok');
    el.healthText.textContent = text || '服务已连接';
  } else {
    el.healthDot.classList.remove('ok');
    el.healthText.textContent = text || '服务未连接';
  }
}

async function checkHealth() {
  try {
    const r = await fetch('/api/health');
    const j = await r.json();
    setHealth(true, `服务正常 (${j.node})`);
  } catch (_) {
    setHealth(false, '服务未连接（请先 npm start）');
  }
}

function invalidateAnalysis(message = '已走子：分析结果已失效，需要重新分析。') {
  state.analysis = null;
  el.btnApplyBest.disabled = true;
  el.analysisBox.innerHTML = `<div class="muted">${message}</div>`;
  el.explainBox.innerHTML = '<div class="muted">请重新分析后再生成讲解。</div>';
  el.analysisMeta.textContent = '';
}

function refreshFenUI() {
  const fen = game.fen();
  el.fenInput.value = fen;
  el.fenShort.textContent = fen.length > 60 ? fen.slice(0, 60) + '…' : fen;
  el.turnText.textContent = game.turn() === 'r' ? '红方' : '黑方';
}

function buildBoardGrid() {
  el.board.innerHTML = '';
  for (let rank = 9; rank >= 0; rank--) {
    for (let fileIdx = 0; fileIdx < 9; fileIdx++) {
      const sq = `${FILES[fileIdx]}${rank}`;
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.square = sq;

      if (rank === 5) cell.classList.add('riverTop');
      if (rank === 4) cell.classList.add('riverBottom');

      cell.addEventListener('click', () => onCellClick(sq));
      el.board.appendChild(cell);
    }
  }
}

function renderBoard() {
  const boardMap = boardMapFromGame();
  const cells = el.board.querySelectorAll('.cell');
  cells.forEach((cell) => {
    const sq = cell.dataset.square;
    const piece = boardMap[sq];
    cell.classList.toggle('selected', state.selected === sq);

    const lm = state.lastMove;
    cell.classList.toggle('lastFrom', Boolean(lm && lm.from === sq));
    cell.classList.toggle('lastTo', Boolean(lm && lm.to === sq));

    cell.innerHTML = '';
    if (piece) {
      const p = document.createElement('div');
      p.className = 'piece ' + (pieceColor(piece) === 'r' ? 'red' : 'black');
      p.textContent = pieceGlyph(piece);
      cell.appendChild(p);
    }
  });
}

function canSelectSquare(square) {
  const piece = getPieceAtSquare(square);
  if (!piece) return false;
  return pieceColor(piece) === game.turn();
}

function applyMoveIccs(move) {
  const moveObj = game.move(move);
  if (!moveObj) return null;
  state.lastMove = {
    from: moveObj.from,
    to: moveObj.to,
    move: moveObj.iccs || move,
  };
  state.selected = null;
  refreshFenUI();
  renderBoard();
  invalidateAnalysis();
  return moveObj;
}

function onCellClick(square) {
  if (!state.selected) {
    if (canSelectSquare(square)) {
      state.selected = square;
      renderBoard();
    }
    return;
  }

  if (square === state.selected) {
    state.selected = null;
    renderBoard();
    return;
  }

  if (canSelectSquare(square)) {
    state.selected = square;
    renderBoard();
    return;
  }

  const move = state.selected + square;
  const moved = applyMoveIccs(move);
  if (!moved) {
    alert(`非法走子：${move}`);
    return;
  }
}

function loadFenFromTextarea() {
  try {
    const fen = el.fenInput.value.trim();
    const validator = game.validate_fen(fen);
    if (!validator?.valid) {
      throw new Error(validator?.error || 'FEN 校验失败');
    }
    const ok = game.load(fen);
    if (!ok) {
      throw new Error('FEN 加载失败');
    }

    state.selected = null;
    state.lastMove = null;
    invalidateAnalysis('已加载 FEN。点击“分析 + 讲解”。');
    refreshFenUI();
    renderBoard();
  } catch (e) {
    alert(String(e.message || e));
  }
}

function setStart() {
  game.reset();
  state.selected = null;
  state.lastMove = null;
  invalidateAnalysis('已重置到开局。点击“分析 + 讲解”。');
  refreshFenUI();
  renderBoard();
}

function undo() {
  const undone = game.undo();
  if (!undone) return;
  state.lastMove = null;
  state.selected = null;
  invalidateAnalysis('已悔棋：分析结果已失效，需要重新分析。');
  refreshFenUI();
  renderBoard();
}

function applyBestMove() {
  const best = state.analysis?.bestmove;
  if (!best) return;
  const moved = applyMoveIccs(best);
  if (!moved) {
    alert(`引擎推荐着法无法落到当前局面：${best}`);
  }
}

function formatScore(score) {
  if (!score) return '?';
  if (score.type === 'cp') {
    const v = Number(score.value);
    const s = (v / 100).toFixed(2);
    return (v >= 0 ? '+' : '') + s;
  }
  if (score.type === 'mate') return `mate ${score.value}`;
  return String(score.value ?? '?');
}

function renderAnalysis(analysis) {
  const engine = analysis.engine?.name ? `${analysis.engine.name}` : 'Pikafish';
  const best = analysis.bestmove || '(none)';
  const bestCn = analysis.bestmoveCn || best;
  el.analysisMeta.textContent = `${engine} | bestmove: ${bestCn}${bestCn !== best ? ` (${best})` : ''}`;

  const lines = analysis.lines || [];

  let html = '';
  html += '<div class="tiny muted">走法已经转成中文象棋记谱。浅色小字里仍保留 ICCS，方便你排查或对照引擎原始输出。</div>';
  html += '<table class="table"><thead><tr><th>#</th><th>depth</th><th>score</th><th>pv</th></tr></thead><tbody>';
  for (const l of lines) {
    const pvCn = (l.pvCn || []).slice(0, 10).join(' → ');
    const pvRaw = (l.pv || []).slice(0, 10).join(' ');
    html += `<tr>
      <td><span class="kbd">${l.multipv ?? 1}</span></td>
      <td>${l.depth ?? '-'}</td>
      <td class="mono">${formatScore(l.score)}</td>
      <td>
        <div>${pvCn || '-'}</div>
        <div class="tiny muted mono">${pvRaw || '-'}</div>
      </td>
    </tr>`;
  }
  html += '</tbody></table>';
  el.analysisBox.innerHTML = html;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


function modeLabel(mode) {
  const map = { attack: '建议进攻', convert: '建议兑现优势', defense: '建议顽强防守', balanced: '均势处理' };
  return map[mode] || mode || '-';
}

function phaseLabel(phase) {
  const map = { opening: '开局', middlegame: '中局', endgame: '残局' };
  return map[phase] || phase || '-';
}

function renderStrategyHtml(strategy) {
  if (!strategy) return '';
  const pa = strategy.positionAssessment || {};
  const mt = strategy.moveTier || {};
  const attack = strategy.attackPlan || {};
  const defense = strategy.defensePlan || {};

  function renderList(items) {
    return (items || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  }

  function renderPieces(items) {
    return (items || []).map((item) => `
      <div class="roleItem">
        <div class="oppTitle">${escapeHtml(item.piece || '')} · ${escapeHtml(item.role || '')}</div>
        <div class="oppDetail">${escapeHtml(item.task || '')}</div>
      </div>
    `).join('');
  }

  function renderPlan(plan, title) {
    if (!plan?.enabled) return '';
    const theme = plan.attackTheme || plan.defenseTheme || {};
    const keyPieces = plan.keyAttackers || plan.keyDefenders || [];
    const area = plan.targetArea || plan.mustHold || [];
    const extra = plan.followUpIdeas || plan.stubbornDefense || [];
    return `
      <div class="sectionCard strategyCard">
        <div class="sectionTitle">${escapeHtml(title)} · ${escapeHtml(plan.planLabel || '')}</div>
        <div class="sectionBody">${escapeHtml(plan.summary || '')}</div>
        <div class="metaRow tiny muted strategyMeta">
          <span>可信度 ${(Number(plan.confidence || 0) * 100).toFixed(0)}%</span>
          <span>${escapeHtml(plan.urgency || '')}</span>
          <span>${escapeHtml(theme.label || '')}</span>
        </div>
        ${theme.why ? `<div class="tiny muted strategyHint">${escapeHtml(theme.why)}</div>` : ''}
        <div class="grid2">
          <div class="miniCard">
            <div class="miniTitle">主目标 / 核心区域</div>
            <div class="sectionBody">${escapeHtml(plan.mainGoal || (plan.mainDanger || []).join('；'))}</div>
            ${area.length ? `<ul class="miniList">${renderList(area)}</ul>` : ''}
          </div>
          <div class="miniCard">
            <div class="miniTitle">行动顺序</div>
            <ul class="miniList">${renderList(plan.actionOrder || [])}</ul>
          </div>
        </div>
        ${keyPieces.length ? `<div class="miniCard"><div class="miniTitle">关键子力</div>${renderPieces(keyPieces)}</div>` : ''}
        ${extra.length ? `<div class="miniCard"><div class="miniTitle">后续 / 顽强点</div><ul class="miniList">${renderList(extra)}</ul></div>` : ''}
        ${(plan.avoid || []).length ? `<div class="miniCard"><div class="miniTitle">别这样下</div><ul class="miniList">${renderList(plan.avoid || [])}</ul></div>` : ''}
      </div>
    `;
  }

  return `
    <div class="sectionCard strategyTop">
      <div class="sectionTitle">局面判断</div>
      <div class="metaRow tiny muted">
        <span>${escapeHtml(phaseLabel(pa.phase))}</span>
        <span>${escapeHtml(modeLabel(pa.recommendedMode))}</span>
        <span>${escapeHtml(pa.advantageBand || '')}</span>
        <span>可信度 ${(Number(pa.confidence || 0) * 100).toFixed(0)}%</span>
      </div>
      <div class="sectionBody">招法等级：<b>${escapeHtml(mt.label || '')}</b>。${escapeHtml(mt.tierReason || '')}</div>
      ${mt.delta12 != null ? `<div class="tiny muted strategyHint">第 1 与第 2 选择分差：${escapeHtml((mt.delta12 >= 0 ? '+' : '') + Number(mt.delta12).toFixed(2))} 分</div>` : ''}
    </div>
    ${renderPlan(attack, '进攻计划')}
    ${renderPlan(defense, '防守计划')}
  `;
}

function renderExplain(explanation) {
  const badge = explanation?.mode === 'llm' ? 'AI版' : '规则版';
  const card = explanation?.card;
  if (!card) {
    el.explainBox.textContent = `【${badge}】

` + (explanation?.text || '');
    return;
  }

  const opponentHtml = (card.sections?.opponentCommon || []).map((item, idx) => `
    <div class="oppItem">
      <div class="oppIndex">${idx + 1}</div>
      <div>
        <div class="oppTitle">${escapeHtml(item.title || '')}</div>
        <div class="oppDetail">${escapeHtml(item.detail || '')}</div>
      </div>
    </div>
  `).join('');

  const keywordHtml = (card.keywords || []).map((item) => `<span class="tag">${escapeHtml(item)}</span>`).join('');
  const failMark = '（LLM 调用失败';
  const failIdx = typeof explanation?.text === 'string' ? explanation.text.indexOf(failMark) : -1;
  const strategyHtml = renderStrategyHtml(explanation?.strategy);
  const llmNote = failIdx >= 0
    ? `<div class="tiny muted llmNote">${escapeHtml(explanation.text.slice(failIdx))}</div>`
    : '';

  el.explainBox.innerHTML = `
    <div class="explainHeader">
      <span class="pill">${badge}</span>
      <span class="tiny muted">Schema: ${escapeHtml(explanation?.schemaVersion || card.version || 'n/a')}</span>
    </div>
    <div class="headline">${escapeHtml(card.headline || '')}</div>
    <div class="summary">${escapeHtml(card.summary || '')}</div>
    <div class="metaRow tiny muted">
      <span>${escapeHtml(card.move?.side || '')}</span>
      <span>${escapeHtml(card.move?.bestmoveCn || '')}</span>
      <span>${escapeHtml(card.evaluation?.bestScoreText || '')}</span>
      <span>${escapeHtml(card.evaluation?.scoreGapText || '')}</span>
    </div>
    <div class="tagRow">${keywordHtml}</div>
    <div class="sectionCard">
      <div class="sectionTitle">目的</div>
      <div class="sectionBody">${escapeHtml(card.sections?.purpose || '')}</div>
    </div>
    <div class="sectionCard">
      <div class="sectionTitle">先手点</div>
      <div class="sectionBody">${escapeHtml(card.sections?.initiative || '')}</div>
    </div>
    <div class="sectionCard">
      <div class="sectionTitle">不走会</div>
      <div class="sectionBody">${escapeHtml(card.sections?.ifNotPlay || '')}</div>
    </div>
    <div class="sectionCard">
      <div class="sectionTitle">风险</div>
      <div class="sectionBody">${escapeHtml(card.sections?.risk || '')}</div>
    </div>
    <div class="sectionCard">
      <div class="sectionTitle">后续</div>
      <div class="sectionBody">${escapeHtml(card.sections?.followUp || '')}</div>
    </div>
    <div class="sectionCard">
      <div class="sectionTitle">对手常见</div>
      <div class="sectionBody">${opponentHtml}</div>
    </div>
    ${strategyHtml}
    <details class="evidenceBox">
      <summary>查看证据线</summary>
      <div class="tiny muted evidenceLine"><b>主线：</b>${escapeHtml(card.evidence?.mainLine || '')}</div>
      <div class="tiny muted evidenceLine"><b>替代线：</b>${escapeHtml(card.evidence?.alternativeMove || '')}</div>
      <div class="tiny muted evidenceLine"><b>对手应对：</b>${escapeHtml(card.evidence?.replyLine || '')}</div>
    </details>
    ${llmNote}
  `;
}

async function analyzeAndExplain() {
  const fen = game.fen();
  const depth = Number(el.depthInput.value || 16);
  const multiPV = Number(el.multiPvInput.value || 3);

  el.analysisBox.innerHTML = '<div class="muted">分析中…</div>';
  el.explainBox.innerHTML = '<div class="muted">准备生成讲解…</div>';
  el.analysisMeta.textContent = '';

  try {
    const resp = await fetch('/api/analyze_and_explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fen, depth, multiPV }),
    });
    const data = await resp.json();
    if (!data.ok) throw new Error(data.error || '请求失败');

    state.analysis = data.analysis;
    renderAnalysis(data.analysis);

    if (data.explanation) {
      renderExplain(data.explanation);
    } else {
      el.explainBox.innerHTML = '<div class="muted">未返回讲解。</div>';
    }

    el.btnApplyBest.disabled = !state.analysis?.bestmove;
  } catch (e) {
    el.analysisBox.innerHTML = `<div class="muted">❌ 分析失败：<span class="mono">${String(e.message || e)}</span></div>`;
    el.explainBox.innerHTML = '<div class="muted">提示：检查引擎路径 / 权重文件 / .env 配置。</div>';
  }
}

function bindUI() {
  el.btnStart.addEventListener('click', setStart);
  el.btnUndo.addEventListener('click', undo);
  el.btnApplyBest.addEventListener('click', applyBestMove);
  el.btnLoadFen.addEventListener('click', loadFenFromTextarea);
  el.btnAnalyze.addEventListener('click', analyzeAndExplain);
}

(function init() {
  buildBoardGrid();
  bindUI();
  game.load(START_FEN);
  refreshFenUI();
  renderBoard();
  checkHealth();
})();
