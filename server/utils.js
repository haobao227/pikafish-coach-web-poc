const path = require('node:path');

const FILES = ['a','b','c','d','e','f','g','h','i'];

function normalizeClientTurn(turn) {
  const t = String(turn || '').trim().toLowerCase();
  if (t === 'r' || t === 'w') return 'r';
  if (t === 'b') return 'b';
  throw new Error(`FEN turn 字段必须是 r / w / b，当前: ${turn}`);
}

function normalizeEngineTurn(turn) {
  return normalizeClientTurn(turn) === 'r' ? 'w' : 'b';
}

function normalizeFenTurn(fen, target = 'client') {
  if (typeof fen !== 'string') throw new Error('FEN 必须是字符串');
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) throw new Error('FEN 格式不正确：至少需要 "<placement> <turn>"');
  const rawTurn = parts[1];
  parts[1] = target === 'engine' ? normalizeEngineTurn(rawTurn) : normalizeClientTurn(rawTurn);
  return parts.join(' ');
}

/**
 * Parse Xiangqi FEN.
 * Accepts frontend/client turns (r/b) and engine turns (w/b).
 */
function parseFen(fen) {
  if (typeof fen !== 'string') throw new Error('FEN 必须是字符串');
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) throw new Error('FEN 格式不正确：至少需要 "<placement> <turn>"');
  const placement = parts[0];
  const rawTurn = parts[1];
  const rest = parts.slice(2);
  const turn = normalizeClientTurn(rawTurn);
  const engineTurn = normalizeEngineTurn(rawTurn);
  return { placement, rawTurn: rawTurn.toLowerCase(), turn, engineTurn, rest };
}

/**
 * placement -> board map: { "a0": "R", ... }
 */
function parsePlacementToBoard(placement) {
  const ranks = placement.split('/');
  if (ranks.length !== 10) throw new Error('FEN placement 需要 10 行（10 ranks）');
  const board = {};
  for (let rankIdx = 0; rankIdx < 10; rankIdx++) {
    const rankStr = ranks[rankIdx];
    const rank = 9 - rankIdx; // top is 9, bottom is 0
    let fileIdx = 0;
    for (const ch of rankStr) {
      if (/\d/.test(ch)) {
        const n = Number(ch);
        fileIdx += n;
      } else {
        const file = FILES[fileIdx];
        if (!file) throw new Error(`FEN placement 超出 9 列：rank=${rank} fileIdx=${fileIdx}`);
        const sq = `${file}${rank}`;
        board[sq] = ch;
        fileIdx += 1;
      }
    }
    if (fileIdx !== 9) throw new Error(`FEN placement 每行需要正好 9 列，rank=${rank} got=${fileIdx}`);
  }
  return board;
}

function boardToPlacement(board) {
  const ranks = [];
  for (let rank = 9; rank >= 0; rank--) {
    let empty = 0;
    let row = '';
    for (let fileIdx = 0; fileIdx < 9; fileIdx++) {
      const sq = `${FILES[fileIdx]}${rank}`;
      const piece = board[sq];
      if (!piece) {
        empty++;
      } else {
        if (empty) {
          row += String(empty);
          empty = 0;
        }
        row += piece;
      }
    }
    if (empty) row += String(empty);
    ranks.push(row);
  }
  return ranks.join('/');
}

function isUpper(ch) {
  return ch === ch.toUpperCase();
}

function pieceColor(pieceChar) {
  if (!pieceChar) return null;
  return isUpper(pieceChar) ? 'r' : 'b'; // red or black
}

function pieceType(pieceChar) {
  if (!pieceChar) return null;
  return pieceChar.toLowerCase(); // k a b n r c p
}

function pieceShortName(pieceChar) {
  if (!pieceChar) return '';
  const color = pieceColor(pieceChar);
  const type = pieceType(pieceChar);
  const map = {
    k: color === 'r' ? '帅' : '将',
    a: color === 'r' ? '仕' : '士',
    b: color === 'r' ? '相' : '象',
    n: '马',
    r: '车',
    c: '炮',
    p: color === 'r' ? '兵' : '卒',
  };
  return map[type] || type;
}

function pieceName(pieceChar) {
  if (!pieceChar) return '';
  const color = pieceColor(pieceChar);
  const colorName = color === 'r' ? '红' : '黑';
  return colorName + pieceShortName(pieceChar);
}

function toggleTurn(turn) {
  return normalizeClientTurn(turn) === 'r' ? 'b' : 'r';
}

/**
 * Apply ICCS move like "h2e2" onto board map.
 * This function does NOT validate legality. It assumes the move is legal.
 */
function applyMove(board, move) {
  if (typeof move !== 'string' || move.length < 4) throw new Error(`move 格式不正确: ${move}`);
  const from = move.slice(0, 2);
  const to = move.slice(2, 4);

  const movedPiece = board[from];
  if (!movedPiece) throw new Error(`from 格没有棋子: ${from}`);

  const capturedPiece = board[to] || null;

  const next = { ...board };
  delete next[from];
  next[to] = movedPiece;

  return { from, to, movedPiece, capturedPiece, board: next };
}

function formatScore(scoreObj) {
  if (!scoreObj) return '?';
  if (scoreObj.type === 'cp') {
    const v = Number(scoreObj.value);
    const s = (v / 100).toFixed(2);
    return (v >= 0 ? '+' : '') + s;
  }
  if (scoreObj.type === 'mate') {
    const v = Number(scoreObj.value);
    return `mate ${v}`;
  }
  return String(scoreObj.value ?? '?');
}

function projectRoot() {
  return path.join(__dirname, '..');
}

function squareToFileRank(square) {
  if (typeof square !== 'string' || square.length < 2) {
    throw new Error(`非法格子: ${square}`);
  }
  const file = square[0];
  const rank = Number(square.slice(1));
  if (!FILES.includes(file) || !Number.isInteger(rank) || rank < 0 || rank > 9) {
    throw new Error(`非法格子: ${square}`);
  }
  return { file, rank };
}

function fileNumberForSide(file, side) {
  const idx = FILES.indexOf(file);
  if (idx < 0) throw new Error(`非法 file: ${file}`);
  return side === 'r' ? 9 - idx : idx + 1;
}

function sideForwardDelta(side, fromRank, toRank) {
  return side === 'r' ? toRank - fromRank : fromRank - toRank;
}

function moveOriginLabel(board, from, movedPiece) {
  const side = pieceColor(movedPiece);
  const type = pieceType(movedPiece);
  const { file: fromFile, rank: fromRank } = squareToFileRank(from);
  const filePeers = Object.keys(board)
    .filter((sq) => sq !== from && sq[0] === fromFile && board[sq] && board[sq].toLowerCase() === type && pieceColor(board[sq]) === side)
    .map((sq) => ({ sq, rank: squareToFileRank(sq).rank }))
    .sort((a, b) => a.rank - b.rank);

  if (!filePeers.length) {
    return String(fileNumberForSide(fromFile, side));
  }

  const ordered = [...filePeers, { sq: from, rank: fromRank }].sort((a, b) => a.rank - b.rank);
  const selfIndex = ordered.findIndex((it) => it.sq === from);

  if (ordered.length === 2) {
    if (side === 'r') return selfIndex === 1 ? '前' : '后';
    return selfIndex === 0 ? '前' : '后';
  }

  return String(fileNumberForSide(fromFile, side));
}

function moveToChinese(board, turn, move, options = {}) {
  const { withColor = true, includeRaw = false } = options;
  const res = applyMove(board, move);
  const side = pieceColor(res.movedPiece) || normalizeClientTurn(turn);
  const type = pieceType(res.movedPiece);
  const piece = pieceShortName(res.movedPiece);
  const colorPrefix = withColor ? (side === 'r' ? '红' : '黑') : '';

  const { file: fromFile, rank: fromRank } = squareToFileRank(res.from);
  const { file: toFile, rank: toRank } = squareToFileRank(res.to);

  const fromLabel = moveOriginLabel(board, res.from, res.movedPiece);
  const toFileNum = fileNumberForSide(toFile, side);
  const forward = sideForwardDelta(side, fromRank, toRank);

  let action = '平';
  let detail = String(toFileNum);

  if (fromFile === toFile) {
    action = forward > 0 ? '进' : '退';
    detail = String(Math.abs(forward));
  } else if (fromRank === toRank) {
    action = '平';
    detail = String(toFileNum);
  } else if (['n', 'b', 'a'].includes(type)) {
    action = forward > 0 ? '进' : '退';
    detail = String(toFileNum);
  } else {
    action = forward > 0 ? '进' : '退';
    detail = String(Math.abs(forward));
  }

  const prefixText = ['前', '后', '中'].includes(fromLabel)
    ? `${colorPrefix}${fromLabel}${piece}`
    : `${colorPrefix}${piece}${fromLabel}`;
  const text = `${prefixText}${action}${detail}`;
  return includeRaw ? `${text}(${move})` : text;
}

function pvToChinese(fen, pv, options = {}) {
  const { placement, turn } = parseFen(fen);
  let board = parsePlacementToBoard(placement);
  let side = turn;
  const out = [];

  for (const move of (pv || [])) {
    if (!move) continue;
    try {
      out.push(moveToChinese(board, side, move, options));
      const res = applyMove(board, move);
      board = res.board;
      side = toggleTurn(side);
    } catch (_) {
      out.push(options.includeRaw ? String(move) : String(move));
      break;
    }
  }

  return out;
}

function annotateAnalysisWithChineseMoves(fen, analysis, options = {}) {
  if (!analysis || typeof analysis !== 'object') return analysis;

  const cloned = {
    ...analysis,
    bestmoveCn: analysis.bestmove || '',
    lines: Array.isArray(analysis.lines) ? analysis.lines.map((line) => ({ ...line })) : [],
  };

  try {
    const { placement, turn } = parseFen(fen);
    const board = parsePlacementToBoard(placement);
    cloned.bestmoveCn = analysis.bestmove ? moveToChinese(board, turn, analysis.bestmove, options) : '';
  } catch (_) {
    cloned.bestmoveCn = analysis.bestmove || '';
  }

  cloned.lines = cloned.lines.map((line) => ({
    ...line,
    pvCn: pvToChinese(fen, line.pv || [], options),
  }));

  return cloned;
}

module.exports = {
  parseFen,
  normalizeClientTurn,
  normalizeEngineTurn,
  normalizeFenTurn,
  parsePlacementToBoard,
  boardToPlacement,
  applyMove,
  pieceName,
  pieceShortName,
  pieceColor,
  pieceType,
  toggleTurn,
  formatScore,
  projectRoot,
  FILES,
  moveToChinese,
  pvToChinese,
  annotateAnalysisWithChineseMoves,
};
