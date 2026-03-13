const { analyzePosition } = require('./engine');
const {
  parseFen,
  parsePlacementToBoard,
  boardToPlacement,
  applyMove,
  pieceName,
  pieceShortName,
  pieceType,
  pieceColor,
  toggleTurn,
  moveToChinese,
  annotateAnalysisWithChineseMoves,
  formatScore,
  FILES,
} = require('./utils');

const EXPLANATION_SCHEMA_VERSION = 'coach_explanation_v1';
const STRATEGY_SCHEMA_VERSION = 'coach_strategy_v1';

const EXPLANATION_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EXPLANATION_SCHEMA_VERSION,
  type: 'object',
  additionalProperties: false,
  required: ['version', 'headline', 'summary', 'move', 'evaluation', 'sections', 'keywords', 'evidence'],
  properties: {
    version: { const: EXPLANATION_SCHEMA_VERSION },
    headline: { type: 'string' },
    summary: { type: 'string' },
    move: {
      type: 'object',
      additionalProperties: false,
      required: ['side', 'bestmove', 'bestmoveCn'],
      properties: {
        side: { enum: ['红方', '黑方'] },
        bestmove: { type: 'string' },
        bestmoveCn: { type: 'string' },
        movedPiece: { type: 'string' },
        capture: { type: ['string', 'null'] },
      },
    },
    evaluation: {
      type: 'object',
      additionalProperties: false,
      required: ['bestScoreText', 'scoreGapText'],
      properties: {
        bestScoreText: { type: 'string' },
        scoreGapText: { type: 'string' },
        gapValue: { type: ['number', 'null'] },
      },
    },
    sections: {
      type: 'object',
      additionalProperties: false,
      required: ['purpose', 'initiative', 'ifNotPlay', 'risk', 'followUp', 'opponentCommon'],
      properties: {
        purpose: { type: 'string' },
        initiative: { type: 'string' },
        ifNotPlay: { type: 'string' },
        risk: { type: 'string' },
        followUp: { type: 'string' },
        opponentCommon: {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'detail'],
            properties: {
              title: { type: 'string' },
              detail: { type: 'string' },
            },
          },
        },
      },
    },
    keywords: { type: 'array', items: { type: 'string' }, maxItems: 8 },
    evidence: {
      type: 'object',
      additionalProperties: false,
      required: ['mainLine', 'alternativeMove', 'replyLine'],
      properties: {
        mainLine: { type: 'string' },
        alternativeMove: { type: 'string' },
        replyLine: { type: 'string' },
      },
    },
  },
};

const STRATEGY_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: STRATEGY_SCHEMA_VERSION,
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'positionAssessment', 'moveTier', 'attackPlan', 'defensePlan'],
  properties: {
    schema: { const: STRATEGY_SCHEMA_VERSION },
    positionAssessment: {
      type: 'object',
      additionalProperties: false,
      required: ['sideToMove', 'phase', 'advantageBand', 'recommendedMode', 'confidence'],
      properties: {
        sideToMove: { enum: ['red', 'black'] },
        phase: { enum: ['opening', 'middlegame', 'endgame'] },
        advantageBand: { type: 'string' },
        recommendedMode: { enum: ['attack', 'convert', 'defense', 'balanced'] },
        confidence: { type: 'number' },
      },
    },
    moveTier: {
      type: 'object',
      additionalProperties: false,
      required: ['label', 'code', 'delta12', 'tierReason'],
      properties: {
        label: { type: 'string' },
        code: { type: 'string' },
        delta12: { type: ['number', 'null'] },
        tierReason: { type: 'string' },
      },
    },
    attackPlan: { type: 'object' },
    defensePlan: { type: 'object' },
  },
};

const FIELD_RULES = [
  {
    field: 'positionAssessment.phase',
    rule: '残局优先按“任一方只剩车马炮兵四类中的两类或更少”判定；若非残局且回合数大于 10，则判为中局，否则为开局。',
    source: 'fen rest(fullmove), board piece families',
  },
  {
    field: 'positionAssessment.recommendedMode',
    rule: '根据当前行动方视角的评分、王城安全、线路压力与多条强线是否会聚，判断是 attack / convert / defense / balanced。',
    source: 'line1 score, sideEval, palacePressure, convergence',
  },
  {
    field: 'moveTier.*',
    rule: '以当前行动方视角比较第 1 与第 2 选择的分差，生成“几乎必选 / 明显更优 / 优先推荐 / 均可考虑 / 多解局面”等等级。',
    source: 'line1 score, line2 score, sideToMove',
  },
  {
    field: 'attackPlan.*',
    rule: '优势或主动局面下，根据优势来源、火力会聚点、关键运子与后续衔接，输出进攻计划卡。',
    source: 'features, line themes, best/reply lines',
  },
  {
    field: 'defensePlan.*',
    rule: '劣势或受压局面下，根据主要危险、必须先守的底线、可争取的反击点，输出顽强防守计划卡。',
    source: 'features, best/reply lines, king safety',
  },
  {
    field: 'sections.initiative',
    rule: '在普通讲解卡中引用 moveTier，把“唯一正路 / 明显更优 / 第一第二都能下但第一更顺”等提示写得更像教练。',
    source: 'moveTier',
  },
];

const PIECE_VALUE = { k: 100, r: 9, c: 4.5, n: 4, p: 1, a: 1, b: 1 };
const MAJOR_FAMILIES = new Set(['r', 'n', 'c', 'p']);

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function uniq(arr) {
  return Array.from(new Set((arr || []).filter(Boolean)));
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function parseSquare(square) {
  if (!square || square.length < 2) return { file: 'a', rank: 0, fileIndex: 0 };
  const file = square[0];
  const rank = Number(square.slice(1));
  return { file, rank, fileIndex: Math.max(0, FILES.indexOf(file)) };
}

function scoreToNumber(score) {
  if (!score) return null;
  if (score.type === 'cp') return Number(score.value) / 100;
  if (score.type === 'mate') return Number(score.value) > 0 ? 99 : -99;
  return null;
}

function scoreForSide(score, side) {
  const n = scoreToNumber(score);
  if (n == null) return null;
  return side === 'r' ? n : -n;
}

function scoreGapForSide(line1, line2, side) {
  const a = scoreForSide(line1?.score, side);
  const b = scoreForSide(line2?.score, side);
  if (a == null || b == null) return null;
  return a - b;
}

function buildFenAfterMove(fen, move) {
  const { placement, turn, rest } = parseFen(fen);
  const board = parsePlacementToBoard(placement);
  const applied = applyMove(board, move);
  const nextPlacement = boardToPlacement(applied.board);
  const nextTurn = toggleTurn(turn);
  return [nextPlacement, nextTurn, ...(rest || [])].join(' ').trim();
}

function parseFullmove(rest) {
  const nums = (rest || []).map((v) => Number(v)).filter((n) => Number.isFinite(n));
  return nums.length ? nums[nums.length - 1] : 1;
}

function countFamilies(board, side) {
  const kinds = new Set();
  const counts = { r: 0, n: 0, c: 0, p: 0 };
  for (const piece of Object.values(board)) {
    if (pieceColor(piece) !== side) continue;
    const t = pieceType(piece);
    if (MAJOR_FAMILIES.has(t)) {
      counts[t] += 1;
      kinds.add(t);
    }
  }
  return { kindCount: kinds.size, counts };
}

function isEndgame(board) {
  const red = countFamilies(board, 'r');
  const black = countFamilies(board, 'b');
  return red.kindCount <= 2 || black.kindCount <= 2;
}

function locateKings(board) {
  let red = null;
  let black = null;
  for (const [sq, piece] of Object.entries(board)) {
    if (piece === 'K') red = sq;
    if (piece === 'k') black = sq;
  }
  return { red, black };
}

function isInEnemyHalf(square, side) {
  const { rank } = parseSquare(square);
  return side === 'r' ? rank >= 5 : rank <= 4;
}

function isCrossRiverPawn(square, side) {
  const { rank } = parseSquare(square);
  return side === 'r' ? rank >= 5 : rank <= 4;
}

function areaFromSquare(square, attackerSide, defenderSide) {
  const { fileIndex, rank } = parseSquare(square);
  const enemyPalaceRanks = defenderSide === 'b' ? [7, 8, 9] : [0, 1, 2];
  const inCenter = fileIndex >= 3 && fileIndex <= 5;
  const inLeft = fileIndex <= 2;
  const inRight = fileIndex >= 6;
  if (enemyPalaceRanks.includes(rank) && inCenter) return '将门前线';
  if (enemyPalaceRanks.includes(rank)) return '底线';
  if (inCenter) return '中路';
  if (inLeft) return attackerSide === 'r' ? '左翼' : '右翼';
  if (inRight) return attackerSide === 'r' ? '右翼' : '左翼';
  return '边路';
}

function extractBoardFeatures(board) {
  const material = {
    redMajorPlus: 0,
    redMinorPlus: 0,
    crossRiverPawnRed: 0,
    crossRiverPawnBlack: 0,
  };
  const materialValue = { red: 0, black: 0 };
  const mobility = {
    redRookActive: 0,
    redCannonActive: 0,
    redKnightActive: 0,
    blackRookActive: 0,
    blackCannonActive: 0,
    blackKnightActive: 0,
  };
  const pieceRoles = {
    red: { mainAttackers: [], inactivePieces: [] },
    black: { mainAttackers: [], inactivePieces: [] },
  };

  for (const [sq, piece] of Object.entries(board)) {
    const side = pieceColor(piece);
    const type = pieceType(piece);
    if (MAJOR_FAMILIES.has(type)) {
      if (type === 'p' && isCrossRiverPawn(sq, side)) {
        if (side === 'r') material.crossRiverPawnRed += 1;
        else material.crossRiverPawnBlack += 1;
      }
      const active = isInEnemyHalf(sq, side);
      if (type === 'r') mobility[side === 'r' ? 'redRookActive' : 'blackRookActive'] += active ? 1 : 0;
      if (type === 'c') mobility[side === 'r' ? 'redCannonActive' : 'blackCannonActive'] += active ? 1 : 0;
      if (type === 'n') mobility[side === 'r' ? 'redKnightActive' : 'blackKnightActive'] += active ? 1 : 0;
      materialValue[side === 'r' ? 'red' : 'black'] += PIECE_VALUE[type] || 0;
      if (active && type !== 'p') pieceRoles[side === 'r' ? 'red' : 'black'].mainAttackers.push(pieceName(piece));
      if (!active && type !== 'p') pieceRoles[side === 'r' ? 'red' : 'black'].inactivePieces.push(pieceName(piece));
    } else {
      materialValue[side === 'r' ? 'red' : 'black'] += PIECE_VALUE[type] || 0;
    }
  }

  material.redMajorPlus = round2(materialValue.red - materialValue.black);
  material.redMinorPlus = clamp(
    (mobility.redRookActive + mobility.redCannonActive + mobility.redKnightActive)
      - (mobility.blackRookActive + mobility.blackCannonActive + mobility.blackKnightActive),
    -9,
    9,
  );

  pieceRoles.red.mainAttackers = uniq(pieceRoles.red.mainAttackers).slice(0, 3);
  pieceRoles.red.inactivePieces = uniq(pieceRoles.red.inactivePieces).slice(0, 3);
  pieceRoles.black.mainAttackers = uniq(pieceRoles.black.mainAttackers).slice(0, 3);
  pieceRoles.black.inactivePieces = uniq(pieceRoles.black.inactivePieces).slice(0, 3);

  return { material, mobility, pieceRoles };
}

function kingSafety(board, side, pressure = 0) {
  let guards = 0;
  let bishops = 0;
  for (const piece of Object.values(board)) {
    if (pieceColor(piece) !== side) continue;
    const t = pieceType(piece);
    if (t === 'a') guards += 1;
    if (t === 'b') bishops += 1;
  }
  const base = 0.3 + guards * 0.17 + bishops * 0.12 - pressure * 0.35;
  return round2(clamp(base, 0, 1));
}

function extractLineThemes({ fen, analysis, side }) {
  const { placement, turn } = parseFen(fen);
  const enemy = side === 'r' ? 'b' : 'r';
  const lines = (analysis?.lines || []).slice(0, 3);
  const pieceFreq = new Map();
  const targetFreq = new Map();
  const areas = [];
  const destSquares = [];
  const ownMoveCns = [];
  const enemyMoveCns = [];

  for (const line of lines) {
    let board = parsePlacementToBoard(placement);
    let mover = turn;
    for (let i = 0; i < Math.min((line.pv || []).length, 8); i++) {
      const mv = line.pv[i];
      try {
        const res = applyMove(board, mv);
        const cn = moveToChinese(board, mover, mv, { withColor: true });
        if (mover === side) {
          const label = pieceName(res.movedPiece);
          pieceFreq.set(label, (pieceFreq.get(label) || 0) + 1);
          const area = areaFromSquare(res.to, side, enemy);
          targetFreq.set(area, (targetFreq.get(area) || 0) + 1);
          areas.push(area);
          destSquares.push(res.to);
          ownMoveCns.push(cn);
        } else {
          enemyMoveCns.push(cn);
        }
        board = res.board;
        mover = toggleTurn(mover);
      } catch (_) {
        break;
      }
    }
  }

  const topPieces = [...pieceFreq.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label).slice(0, 3);
  const topAreas = [...targetFreq.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label).slice(0, 3);
  const maxAreaHits = [...targetFreq.values()].sort((a, b) => b - a)[0] || 0;
  const converges = maxAreaHits >= 2 || topPieces.length > 0;

  return {
    topPieces,
    topAreas,
    converges,
    destSquares: uniq(destSquares),
    ownMoveCns: uniq(ownMoveCns).slice(0, 6),
    enemyMoveCns: uniq(enemyMoveCns).slice(0, 6),
  };
}

function estimatePalacePressure({ fen, analysis, attackerSide }) {
  const defenderSide = attackerSide === 'r' ? 'b' : 'r';
  const enemyPalaceRanks = defenderSide === 'b' ? new Set([7, 8, 9]) : new Set([0, 1, 2]);
  let total = 0;
  let hits = 0;
  const { placement, turn } = parseFen(fen);
  for (const line of (analysis?.lines || []).slice(0, 3)) {
    let board = parsePlacementToBoard(placement);
    let mover = turn;
    for (let i = 0; i < Math.min((line.pv || []).length, 8); i++) {
      const mv = line.pv[i];
      try {
        const res = applyMove(board, mv);
        if (mover === attackerSide) {
          total += 1;
          const sq = parseSquare(res.to);
          if (enemyPalaceRanks.has(sq.rank) && sq.fileIndex >= 3 && sq.fileIndex <= 5) hits += 1.4;
          else if (enemyPalaceRanks.has(sq.rank)) hits += 1.0;
          else if (sq.fileIndex >= 3 && sq.fileIndex <= 5) hits += 0.5;
        }
        board = res.board;
        mover = toggleTurn(mover);
      } catch (_) {
        break;
      }
    }
  }
  if (!total) return 0;
  return round2(clamp(hits / total, 0, 1));
}

function classifyAdvantageBand(sideEval) {
  if (sideEval >= 8) return 'crushing_advantage';
  if (sideEval >= 5) return 'big_advantage';
  if (sideEval >= 2) return 'clear_better';
  if (sideEval > -2) return 'balanced';
  if (sideEval > -5) return 'worse';
  if (sideEval > -8) return 'severe_pressure';
  return 'critical_defense';
}

function classifyMoveTier({ side, line1, line2 }) {
  const bestScore = scoreForSide(line1?.score, side);
  const secondScore = scoreForSide(line2?.score, side);
  const delta = bestScore == null || secondScore == null ? null : bestScore - secondScore;
  const mate = line1?.score?.type === 'mate';
  if (mate) {
    return { label: '唯一正解', code: 'only_move', delta12: delta, tierReason: '主线已经进入杀棋或近似强制线，不走局面性质就会变。' };
  }
  if (delta == null) {
    return { label: '主线优先', code: 'mainline_preferred', delta12: null, tierReason: '当前没有足够稳定的第二候选分差，只能先按主线理解。' };
  }
  if (delta >= 8) {
    const veryHighSecond = secondScore >= 8;
    return veryHighSecond
      ? { label: '优势放大型首选', code: 'advantage_amplifier', delta12: round2(delta), tierReason: '别的走法也不差，但主线最能把现有优势直接坐实。' }
      : { label: '几乎必选', code: 'almost_forced', delta12: round2(delta), tierReason: '第一招法远超第二选择，其他走法会明显掉节奏。' };
  }
  if (delta >= 5) return { label: '明显更优', code: 'best_clearly_better', delta12: round2(delta), tierReason: '第一招法明显更好，第二选择还能下，但实战感受会差一档。' };
  if (delta >= 3) return { label: '优先推荐', code: 'preferred', delta12: round2(delta), tierReason: '前两种都成立，但第一种更顺、更主动。' };
  if (delta >= 1) return { label: '均可考虑，第一更顺', code: 'both_playable', delta12: round2(delta), tierReason: '前两种都能下，第一种更稳更省心。' };
  return { label: '多解局面', code: 'multi_solutions', delta12: round2(delta), tierReason: '这里不是单解，前几种走法都成立，更适合理解计划而不是死记唯一手。' };
}

function purposeTagFromMove(moveRes) {
  const type = pieceType(moveRes.movedPiece);
  const from = parseSquare(moveRes.from);
  const to = parseSquare(moveRes.to);
  const sameFile = from.file === to.file;
  const sameRank = from.rank === to.rank;
  const distance = Math.abs(from.rank - to.rank) + Math.abs(from.fileIndex - to.fileIndex);

  if (moveRes.capturedPiece) return '先手得子';
  if ((type === 'r' || type === 'c') && sameRank) return '调线换路';
  if ((type === 'r' || type === 'c') && sameFile && distance >= 2) return '压进抢点';
  if (type === 'n') return '跳马调位';
  if (type === 'p') return sameFile ? '兵卒抢位' : '兵卒换线';
  if (type === 'a' || type === 'b') return '补形稳阵';
  if (type === 'k') return '稳王避让';
  return '调整子力';
}

function buildPurposeText({ bestCn, moveRes, purposeTag }) {
  const moved = pieceName(moveRes.movedPiece);
  const captured = moveRes.capturedPiece ? `，顺手吃掉 ${pieceName(moveRes.capturedPiece)}` : '';
  switch (purposeTag) {
    case '先手得子':
      return `${bestCn}的第一层意思很直接，就是用 ${moved}先手得子${captured}，顺便把局面往简化、可控的方向带。`;
    case '调线换路':
      return `${bestCn}更像是在给重子换道，让${moved}从原来的线路挪到更有用的一边，后面更容易形成正面压力。`;
    case '压进抢点':
      return `${bestCn}是在把${moved}往前压，抢占关键格点，逼着对手先处理眼前压力。`;
    case '跳马调位':
      return `${bestCn}属于典型的跳马调位，先把子力摆到更活的位置，再为后手的攻守转换留余地。`;
    case '兵卒抢位':
      return `${bestCn}是在挺兵抢位，先占空间，再为后面的车炮马制造落点和通路。`;
    case '补形稳阵':
      return `${bestCn}并不花哨，它的价值在于补形、补位，让己方阵形更紧，再去接后续计划。`;
    case '稳王避让':
      return `${bestCn}先把帅将位置理顺，核心不是抢子，而是把安全和线路先收拾干净。`;
    default:
      return `${bestCn}主要是在调整子力，让这枚子从“能走”变成“能用”，为后续计划做铺垫。`;
  }
}

function buildSummary({ sideName, bestCn, purposeTag, tierLabel, line1 }) {
  const scoreText = formatScore(line1?.score);
  const map = {
    '先手得子': `这手${bestCn}先把实惠拿到手，再顺势把局面带进 ${sideName}更容易掌控的节奏。`,
    '调线换路': `这手${bestCn}先调线路，再图后续发力，属于一步“先把路打通”的教学型着法。`,
    '压进抢点': `这手${bestCn}重在抢点施压，逼对手先回应，是一手带有节奏感的压迫着。`,
    '跳马调位': `这手${bestCn}表面平稳，实则是在先把马跳活，准备把子力效率慢慢抬起来。`,
    '兵卒抢位': `这手${bestCn}先占空间再谈兑现，不是马上见血，但能把后面的进攻路数越走越顺。`,
    '补形稳阵': `这手${bestCn}先补阵脚，不急着逞快，属于把局面先稳住再扩大战果的思路。`,
    '稳王避让': `这手${bestCn}先把危险收口，思路是先求安全，再找反先。`,
    '调整子力': `这手${bestCn}是很典型的调整手，目的是让子力位置更讲理，再去衔接后面的主线。`,
  };
  return `${map[purposeTag] || map['调整子力']} 当前引擎评价 ${scoreText}，招法等级大致可归到“${tierLabel}”。`;
}

function buildInitiativeText({ tier, bestCn, line2 }) {
  const altCn = line2?.pvCn?.[0] || line2?.pv?.[0] || '另一手自然下法';
  switch (tier.code) {
    case 'only_move':
      return `${bestCn}已经很接近唯一正路，不走它，局面性质就会明显变化。`;
    case 'almost_forced':
      return `${bestCn}几乎属于必选招法。换成 ${altCn} 这类走法，节奏和兑现速度都会明显变差。`;
    case 'advantage_amplifier':
      return `${bestCn}不是“别的都不能下”，但它最能把现有优势直接坐实，属于优势放大型首选。`;
    case 'best_clearly_better':
      return `${bestCn}是当前局面里更硬的一手。第二选择也能下，但整体质量会差一档。`;
    case 'preferred':
      return `${bestCn}和 ${altCn} 都成立，但第一种更顺，先手和衔接感更好。`;
    case 'both_playable':
      return `前两种走法都能下，${bestCn}更稳更主动；若 ${altCn} 对你更好理解，也可作为实战备选。`;
    default:
      return `这里不是单解，${bestCn}只是当前引擎更喜欢的一种处理，重点应放在理解计划而不是背唯一手。`;
  }
}

function buildIfNotPlayText({ line1, line2, tier }) {
  const bestScore = formatScore(line1?.score);
  if (!line2) {
    return `当前引擎没有给出足够可靠的第二候选，至少说明主线 ${line1?.pvCn?.[0] || line1?.pv?.[0] || '这一手'} 在实战上最不容易出问题。`;
  }
  const alt = line2?.pvCn?.[0] || line2?.pv?.[0] || '另一手';
  const altScore = formatScore(line2?.score);
  const mainTail = (line1?.pvCn || line1?.pv || []).slice(1, 4).join(' → ');
  const altTail = (line2?.pvCn || line2?.pv || []).slice(1, 4).join(' → ');
  const prefix = tier.code === 'almost_forced' || tier.code === 'only_move'
    ? '这一步如果不走主线，往往不只是少拿一点分，而是会把整个局面的主导权交还回去。'
    : '这一步如果不走主线，局面通常不会立刻崩，但会把原本更顺的节奏让出去。';
  return `${prefix} 如果改下 ${alt}，引擎大致会从 ${bestScore} 退到 ${altScore}。直观理解就是：主线更容易顺到 ${mainTail || '己方熟悉的节奏'}，而替代线往往会把局面带去 ${altTail || '更拧巴的变化'}。`;
}

function buildRiskText({ moveRes, purposeTag, replyAnalysis }) {
  const type = pieceType(moveRes.movedPiece);
  if (moveRes.capturedPiece) {
    return `这手虽然有即时收获，但风险在于“拿到子以后别贪第二口”。后面仍要注意 ${pieceName(moveRes.movedPiece)} 的落点别过深，避免让对手借机反扑。`;
  }
  if (purposeTag === '调线换路' || purposeTag === '跳马调位' || purposeTag === '调整子力') {
    return `这手本身不直接得子，价值更偏“铺路”。风险不是这一步走错，而是后续如果没有按主线继续施压，先手感会慢慢蒸发。`;
  }
  if (type === 'r' || type === 'c') {
    return `重子压上去以后，最大的风险是线路太深、后路变窄。所以这手之后要继续看退路和呼应，不要只盯着眼前一条线。`;
  }
  if ((replyAnalysis?.lines || []).length >= 2) {
    return `这手并非没有反击点。对手至少还有两种能扛住的应对，所以它更像“抢先安排”，不是一锤定音。`;
  }
  return `这手的代价不算大，但也不是自动赢。它真正的价值要靠后续衔接来兑现。`;
}

function buildFollowUpText({ line1, bestCn }) {
  const opp = line1?.pvCn?.[1] || line1?.pv?.[1];
  const us = line1?.pvCn?.[2] || line1?.pv?.[2];
  const next = line1?.pvCn?.[3] || line1?.pv?.[3];
  if (opp && us) {
    return `主线衔接通常是：先走 ${bestCn}，若对手多半 ${opp} 来顶，你方再用 ${us}${next ? `，继续把局面往 ${next} 这类节奏里推进` : '，把先手继续往前拱'}。`;
  }
  return `这手更看重后续衔接，不宜下完就停。主线思路通常是先把本手的落点站稳，再用下一手把线路和压力真正接起来。`;
}

function buildOpponentCommon({ replyAnalysis, line1 }) {
  const replies = [];
  const replyLines = replyAnalysis?.lines || [];
  for (let i = 0; i < 2; i++) {
    const l = replyLines[i];
    if (l) {
      const opp = l.pvCn?.[0] || l.pv?.[0] || '对手应手';
      const us = l.pvCn?.[1] || l.pv?.[1] || '我方续手';
      replies.push({
        title: `${i + 1}) ${opp}`,
        detail: `这是对手比较自然的一种顶法。主线建议别急着换计划，通常可以接 ${us}，继续围绕原来的先手点推进。`,
      });
    }
  }
  while (replies.length < 2) {
    const idx = replies.length + 1;
    const fallback = line1?.pvCn?.[idx] || line1?.pv?.[idx] || '先稳一步';
    replies.push({
      title: `${idx}) ${fallback}`,
      detail: '这是实战里也常会出现的一种顺手应对，重点不是立刻算死，而是先辨认它是否在化解你这步的原始目的。',
    });
  }
  return replies;
}

function buildKeywords({ purposeTag, tierLabel, moveRes, strategyTags }) {
  const out = new Set();
  out.add(purposeTag);
  out.add(tierLabel);
  if (moveRes.capturedPiece) out.add('得子');
  const type = pieceType(moveRes.movedPiece);
  if (type === 'r' || type === 'c') out.add('重子线路');
  if (type === 'n') out.add('调马');
  if (type === 'p') out.add('抢位');
  if (type === 'a' || type === 'b') out.add('补形');
  for (const tag of strategyTags || []) out.add(tag);
  return Array.from(out).slice(0, 8);
}

function selectAdvantageReasons({ side, materialValueSide, materialValueEnemy, kingSafetyEnemy, kingSafetySide, crossRiverSide, crossRiverEnemy, activeSide, activeEnemy, palacePressure }) {
  const reasons = [];
  if (materialValueSide - materialValueEnemy >= 2.5) reasons.push('子力优势');
  if (kingSafetyEnemy <= 0.42 || palacePressure >= 0.55) reasons.push('王城薄弱');
  if (activeSide - activeEnemy >= 1) reasons.push('子力活跃');
  if (crossRiverSide > crossRiverEnemy) reasons.push('过河兵牵制');
  if (palacePressure >= 0.45) reasons.push('线路控制更好');
  return reasons.slice(0, 3);
}

function pickPlanTypeAttack({ sideEval, purposeTag, kingSafetyEnemy, palacePressure, lineThemes }) {
  if (sideEval >= 5 && (kingSafetyEnemy <= 0.42 || palacePressure >= 0.6)) return 'direct_king_attack';
  if ((purposeTag === '调线换路' || purposeTag === '压进抢点') && lineThemes.converges) return 'line_break_attack';
  if (purposeTag === '跳马调位' || purposeTag === '调整子力' || purposeTag === '补形稳阵') return 'piece_improve_before_attack';
  return 'convert_advantage';
}

function planMetaAttack(planType) {
  const map = {
    direct_king_attack: {
      label: '直扑将门',
      attackTheme: { code: 'rook_cannon_pressure', label: '车炮压线', why: '强线已经把火力推到将门附近，主攻目标很明确。' },
      actionOrder: ['先把火力集中到同一区域', '再逼对手进入连续应手', '确认安全后再兑现得子或成杀'],
      avoid: ['未成型前孤军深入', '只顾一条攻击线而忽略退路', '明明可以稳收却强求一步见效'],
    },
    line_break_attack: {
      label: '打通线路后集中火力',
      attackTheme: { code: 'line_break', label: '打通通道', why: '多条强线都先在调车调炮，让路数先通。' },
      actionOrder: ['先抢关键点并形成先手', '再把第二个大子运到同一区域', '看清对手主防守资源后再兑现'],
      avoid: ['线路刚打通就急着硬冲', '第二个大子还没跟上就单兵冒进', '只顾前压忘了保留转换空间'],
    },
    piece_improve_before_attack: {
      label: '先调子，再发力',
      attackTheme: { code: 'piece_improve', label: '整形后进攻', why: '主线里先把马车炮摆顺，进攻是顺着子力效率走出来的。' },
      actionOrder: ['先把关键子调到位', '再看哪条线最容易成势', '等对手被迫应手后再扩大'],
      avoid: ['把准备手误当成软手', '调子之后没有继续衔接', '为求漂亮攻势放松己方阵型'],
    },
    convert_advantage: {
      label: '先坐实优势，再兑现',
      attackTheme: { code: 'convert_advantage', label: '控险兑现', why: '当前更像是把优势落袋，而不是非要立刻全盘总攻。' },
      actionOrder: ['先把最稳的好处拿到手', '再通过简化或压线减少对手反扑', '维持主动而不是急于冒险'],
      avoid: ['明明能稳赢却强求复杂变化', '贪第二口导致给对手反先', '把优势局面重新下回乱战'],
    },
  };
  return map[planType] || map.convert_advantage;
}

function pickPlanTypeDefense({ sideEval, kingSafetySide, palacePressureEnemy, purposeTag, moveRes }) {
  if (sideEval <= -8 || kingSafetySide <= 0.32) return 'emergency_hold';
  if (moveRes.capturedPiece || purposeTag === '压进抢点') return 'hold_and_counter';
  if (palacePressureEnemy >= 0.55) return 'trade_attackers';
  return 'emergency_hold';
}

function planMetaDefense(planType) {
  const map = {
    emergency_hold: {
      label: '先救火稳局',
      theme: { code: 'emergency_hold', label: '先守底线', why: '当前最要紧的是先把将门和底线守住。' },
      actionOrder: ['先解除最直接威胁', '再把关键防守子站稳', '确认无立即险情后再谈反先'],
      avoid: ['只顾反击不顾将门', '主防守子离开关键线', '在还没稳住时强行贪子'],
    },
    hold_and_counter: {
      label: '守中带攻',
      theme: { code: 'hold_and_counter', label: '先守后反先', why: '最强守法里仍带着一点反击味道，不是纯挨打。' },
      actionOrder: ['先把燃眉之急化掉', '再通过兑子或反手一将争取喘息', '让对手不能无限压缩你的活动空间'],
      avoid: ['把反击当主线，忽略最急的威胁', '为了一点反击点放弃稳守', '守中没有减压，继续被动应手'],
    },
    trade_attackers: {
      label: '先减火力，再求缓手',
      theme: { code: 'trade_attackers', label: '兑攻子减压', why: '对手攻子联动已经成形，优先削减火力密度。' },
      actionOrder: ['先找能兑掉的攻子', '再用挡线或护底减少连续将杀', '等局面降温后再争取简化求生'],
      avoid: ['硬扛双重火力', '明知可兑还逞强不换', '一味退让导致对手越压越顺'],
    },
  };
  return map[planType] || map.emergency_hold;
}

function buildPositionAssessment({ fen, board, side, sideEval, kingSafetySide, kingSafetyEnemy, palacePressureEnemy, lineThemes }) {
  const { rest } = parseFen(fen);
  const fullmove = parseFullmove(rest);
  const phase = isEndgame(board) ? 'endgame' : (fullmove > 10 ? 'middlegame' : 'opening');
  const advantageBand = classifyAdvantageBand(sideEval);
  let recommendedMode = 'balanced';
  if (sideEval >= 5) {
    recommendedMode = kingSafetyEnemy <= 0.45 || palacePressureEnemy >= 0.55 ? 'attack' : 'convert';
  } else if (sideEval >= 3) {
    recommendedMode = lineThemes.converges ? 'attack' : 'convert';
  } else if (sideEval <= -3) {
    recommendedMode = 'defense';
  }
  const confidence = round2(clamp(0.45 + Math.min(Math.abs(sideEval), 8) * 0.04 + (lineThemes.converges ? 0.08 : 0) + (kingSafetySide >= 0.6 ? 0.04 : 0), 0.35, 0.95));
  return {
    sideToMove: side === 'r' ? 'red' : 'black',
    phase,
    advantageBand,
    recommendedMode,
    confidence,
    fullmove,
  };
}

function buildAttackPlan({ enabled, side, moveTier, positionAssessment, sourceOfAdvantage, lineThemes, bestCn, moveRes, sideEval, kingSafetyEnemy, palacePressureEnemy, features }) {
  if (!enabled) {
    return { enabled: false, side: side === 'r' ? 'red' : 'black', planType: null, planLabel: '当前不主张硬讲进攻计划', confidence: 0.42, summary: '当前更适合先看单步处理，暂不强行给出完整进攻计划。', reasonTags: [] };
  }
  const planType = pickPlanTypeAttack({ sideEval, purposeTag: purposeTagFromMove(moveRes), kingSafetyEnemy, palacePressure: palacePressureEnemy, lineThemes });
  const meta = planMetaAttack(planType);
  const sideName = side === 'r' ? '红方' : '黑方';
  const reasonTags = uniq([
    kingSafetyEnemy <= 0.45 ? 'king_pressure' : '',
    palacePressureEnemy >= 0.45 ? 'line_opening' : '',
    lineThemes.converges ? 'attack_convergence' : '',
    moveTier.code,
  ]);
  const topPieces = lineThemes.topPieces.length ? lineThemes.topPieces : [pieceName(moveRes.movedPiece)];
  const keyAttackers = topPieces.slice(0, 3).map((piece, idx) => ({
    piece,
    role: idx === 0 ? '主火力点' : (idx === 1 ? '跟进火力' : '后续增援'),
    task: idx === 0 ? '先把主动点站住并制造持续威胁' : (idx === 1 ? '跟上同一区域，避免形成单兵攻击' : '补到关键点后增强攻势稳定性'),
  }));
  const targetArea = lineThemes.topAreas.length ? lineThemes.topAreas : ['中路'];
  const stagingSquares = uniq(targetArea.map((a) => {
    if (a === '将门前线') return '将门前线';
    if (a === '底线') return '底线';
    if (a === '中路') return '中路压点';
    return `${a}接应点`;
  })).slice(0, 3);
  const summary = planType === 'convert_advantage'
    ? `当前更像是把优势稳稳坐实，而不是强求一步到位。${sideName}先把最稳的好处拿到手，再通过简化或压线慢慢兑现。`
    : `当前更适合围绕 ${targetArea[0] || '关键区域'} 组织火力。${bestCn}不是孤手，它更像整套进攻计划里的第一块齿轮。`;
  const humanChoice = moveTier.code === 'almost_forced' || moveTier.code === 'only_move' ? '人类实战也应优先学主线' : (moveTier.code === 'both_playable' ? '第二选择可作实战备选' : '主线更适合作为教学首选');
  return {
    enabled: true,
    side: side === 'r' ? 'red' : 'black',
    planType,
    planLabel: meta.label,
    confidence: positionAssessment.confidence,
    urgency: sideEval >= 8 ? 'high' : 'medium',
    reasonTags,
    summary,
    sourceOfAdvantage,
    mainGoal: planType === 'convert_advantage'
      ? '先减少对手反扑的可能，再把优势逐步转成更稳的胜势。'
      : '先把火力集中到同一区域，逼对手持续应手，再择机得子或形成决定性压力。',
    attackTheme: meta.attackTheme,
    keyAttackers,
    targetArea,
    stagingSquares,
    actionOrder: meta.actionOrder,
    followUpIdeas: uniq([
      lineThemes.ownMoveCns[1] ? `顺着主线继续考虑 ${lineThemes.ownMoveCns[1]}` : '',
      targetArea.includes('将门前线') ? '确认对手主防守资源后再强行兑现' : '把第二个大子运到同一区域再发力',
      '若对手被迫退守，可转成稳定得子或简化',
    ]).filter(Boolean).slice(0, 3),
    avoid: meta.avoid,
    humanAdvice: {
      engineChoice: '引擎首选',
      humanChoice,
      difficulty: moveTier.code === 'multi_solutions' ? 'medium' : (moveTier.code === 'almost_forced' ? 'medium' : 'hard'),
      note: moveTier.code === 'advantage_amplifier' ? '这不是只有一种下法，但主线最能把优势坐实。' : '先后手顺序很重要，不要把进攻计划拆散。',
    },
    evidence: {
      bestLineTheme: lineThemes.ownMoveCns.slice(0, 3).join(' → ') || '主线在持续往同一区域会聚',
      deltaSupport: moveTier.delta12,
      convergingPieces: topPieces,
      replyPressure: lineThemes.enemyMoveCns.slice(0, 2).join(' / ') || '对手多以被动解围为主',
    },
  };
}

function buildDefensePlan({ enabled, side, positionAssessment, moveTier, lineThemes, sideEval, kingSafetySide, palacePressureEnemy, moveRes, bestCn, features }) {
  if (!enabled) {
    return { enabled: false, side: side === 'r' ? 'red' : 'black', planType: null, planLabel: '当前不是典型守势局面', confidence: 0.42, summary: '当前不需要强行展开完整防守计划卡。', reasonTags: [] };
  }
  const planType = pickPlanTypeDefense({ sideEval, kingSafetySide, palacePressureEnemy, purposeTag: purposeTagFromMove(moveRes), moveRes });
  const meta = planMetaDefense(planType);
  const sideName = side === 'r' ? '红方' : '黑方';
  const reasonTags = uniq([
    kingSafetySide <= 0.42 ? 'must_hold' : '',
    palacePressureEnemy >= 0.5 ? 'reduce_firepower' : '',
    planType === 'hold_and_counter' ? 'defense_with_counterplay' : '',
  ]);
  const keyDefenders = uniq([pieceName(moveRes.movedPiece), ...(side === 'r' ? features.pieceRoles.red.inactivePieces : features.pieceRoles.black.inactivePieces)]).slice(0, 3).map((piece, idx) => ({
    piece,
    role: idx === 0 ? '主防守子' : (idx === 1 ? '护底资源' : '补位资源'),
    task: idx === 0 ? '先把最急的威胁处理掉' : '优先守住关键线，别轻易离位',
  }));
  const mustHold = uniq([
    '将门前线',
    palacePressureEnemy >= 0.5 ? '底线关键点' : '',
    lineThemes.topAreas[0] ? `${lineThemes.topAreas[0]}防守点` : '',
  ]).filter(Boolean).slice(0, 3);
  const counterplayPoint = uniq([
    lineThemes.topAreas[0] ? `${lineThemes.topAreas[0]}反击点` : '',
    (side === 'r' ? features.material.crossRiverPawnRed : features.material.crossRiverPawnBlack) > 0 ? '过河兵牵制点' : '',
    '中路交换点',
  ]).filter(Boolean).slice(0, 3);
  return {
    enabled: true,
    side: side === 'r' ? 'red' : 'black',
    planType,
    planLabel: meta.label,
    confidence: round2(clamp(positionAssessment.confidence - 0.04, 0.35, 0.9)),
    urgency: sideEval <= -8 ? 'high' : 'medium',
    reasonTags,
    summary: `${sideName}当前更像在处理一盘顽强防守局。核心不是一味挨打，而是先守住底线，再设法把压力减下来。`,
    mainDanger: uniq([
      palacePressureEnemy >= 0.5 ? '对手车炮正在往将门附近会聚' : '',
      kingSafetySide <= 0.42 ? '己方将门骨架偏薄，不能再被连续将军' : '',
      '若继续被动应手，局面会越守越窄',
    ]).filter(Boolean).slice(0, 3),
    mustHold,
    defenseTheme: meta.theme,
    keyDefenders,
    counterplayPoint,
    actionOrder: meta.actionOrder,
    stubbornDefense: [
      '优先处理最直接的将门威胁',
      planType === 'trade_attackers' ? '能兑掉一个攻子就不要硬扛双重火力' : '守中仍要带一点反击，避免被无限压缩',
      '等险情降下来后，再考虑简化或换线求生',
    ],
    avoid: meta.avoid,
    humanAdvice: {
      difficulty: sideEval <= -8 ? 'hard' : 'medium',
      note: planType === 'hold_and_counter' ? '不是纯挨打，关键在于先守住，再用一手反先争喘息。' : '这类守势最怕分心，先把将门稳住再谈别的。',
    },
    evidence: {
      bestDefensiveLine: lineThemes.ownMoveCns.slice(0, 3).join(' → ') || bestCn,
      counterLineExists: planType === 'hold_and_counter',
      replyWindow: lineThemes.enemyMoveCns.slice(0, 2).join(' / ') || '对手仍有持续施压手段',
    },
  };
}

async function buildExplanationContext({ fen, analysis }) {
  const { placement, turn } = parseFen(fen);
  const board = parsePlacementToBoard(placement);
  const side = turn;
  const enemy = side === 'r' ? 'b' : 'r';
  const bestmove = analysis?.bestmove;
  if (!bestmove) throw new Error('analysis.bestmove 为空，无法生成讲解');

  const moveRes = applyMove(board, bestmove);
  const bestmoveCn = analysis?.bestmoveCn || moveToChinese(board, turn, bestmove, { withColor: true });
  const line1 = analysis?.lines?.[0] || null;
  const line2 = analysis?.lines?.[1] || null;
  const moveTier = classifyMoveTier({ side, line1, line2 });
  const purposeTag = purposeTagFromMove(moveRes);
  const postFen = buildFenAfterMove(fen, bestmove);

  let replyAnalysis = null;
  try {
    const replyDepthBase = Number(analysis?.input?.depth || process.env.COACH_REPLY_DEPTH || 10);
    const replyDepth = Math.max(8, Math.min(12, replyDepthBase));
    const rawReply = await analyzePosition({ fen: postFen, depth: replyDepth, multiPV: 2 });
    replyAnalysis = annotateAnalysisWithChineseMoves(postFen, rawReply, { withColor: true });
  } catch (_) {
    replyAnalysis = null;
  }

  const boardFeatures = extractBoardFeatures(board);
  const sideKey = side === 'r' ? 'red' : 'black';
  const enemyKey = enemy === 'r' ? 'red' : 'black';
  const lineThemes = extractLineThemes({ fen, analysis, side });
  const palacePressureEnemy = estimatePalacePressure({ fen, analysis, attackerSide: side });
  const palacePressureOnUs = estimatePalacePressure({ fen, analysis, attackerSide: enemy });
  const kingSafetySide = kingSafety(board, side, palacePressureOnUs);
  const kingSafetyEnemy = kingSafety(board, enemy, palacePressureEnemy);
  const sideEval = scoreForSide(line1?.score, side) ?? 0;
  const positionAssessment = buildPositionAssessment({
    fen,
    board,
    side,
    sideEval,
    kingSafetySide,
    kingSafetyEnemy,
    palacePressureEnemy,
    lineThemes,
  });

  const mobility = boardFeatures.mobility;
  const activeSide = (side === 'r'
    ? mobility.redRookActive + mobility.redCannonActive + mobility.redKnightActive
    : mobility.blackRookActive + mobility.blackCannonActive + mobility.blackKnightActive);
  const activeEnemy = (enemy === 'r'
    ? mobility.redRookActive + mobility.redCannonActive + mobility.redKnightActive
    : mobility.blackRookActive + mobility.blackCannonActive + mobility.blackKnightActive);
  const sourceOfAdvantage = selectAdvantageReasons({
    side,
    materialValueSide: side === 'r' ? boardFeatures.material.redMajorPlus : -boardFeatures.material.redMajorPlus,
    materialValueEnemy: side === 'r' ? 0 : 0,
    kingSafetyEnemy,
    kingSafetySide,
    crossRiverSide: side === 'r' ? boardFeatures.material.crossRiverPawnRed : boardFeatures.material.crossRiverPawnBlack,
    crossRiverEnemy: side === 'r' ? boardFeatures.material.crossRiverPawnBlack : boardFeatures.material.crossRiverPawnRed,
    activeSide,
    activeEnemy,
    palacePressure: palacePressureEnemy,
  });

  const attackEnabled = positionAssessment.recommendedMode === 'attack' || positionAssessment.recommendedMode === 'convert';
  const defenseEnabled = positionAssessment.recommendedMode === 'defense';

  const strategy = {
    schema: STRATEGY_SCHEMA_VERSION,
    positionAssessment,
    moveTier,
    attackPlan: buildAttackPlan({
      enabled: attackEnabled,
      side,
      moveTier,
      positionAssessment,
      sourceOfAdvantage,
      lineThemes,
      bestCn: bestmoveCn,
      moveRes,
      sideEval,
      kingSafetyEnemy,
      palacePressureEnemy,
      features: boardFeatures,
    }),
    defensePlan: buildDefensePlan({
      enabled: defenseEnabled,
      side,
      positionAssessment,
      moveTier,
      lineThemes,
      sideEval,
      kingSafetySide,
      palacePressureEnemy,
      moveRes,
      bestCn: bestmoveCn,
      features: boardFeatures,
    }),
  };

  const sideName = side === 'r' ? '红方' : '黑方';
  const purpose = buildPurposeText({ bestCn: bestmoveCn, moveRes, purposeTag });
  const initiativeText = buildInitiativeText({ tier: moveTier, bestCn: bestmoveCn, line2 });
  const ifNotPlay = buildIfNotPlayText({ line1, line2, tier: moveTier });
  const risk = buildRiskText({ moveRes, purposeTag, replyAnalysis });
  const followUp = buildFollowUpText({ line1, bestCn: bestmoveCn });
  const opponentCommon = buildOpponentCommon({ replyAnalysis, line1 });
  const strategyTags = [strategy.positionAssessment.recommendedMode === 'attack' ? '进攻计划' : '', strategy.positionAssessment.recommendedMode === 'defense' ? '顽强防守' : '', strategy.moveTier.label].filter(Boolean);
  const keywords = buildKeywords({ purposeTag, tierLabel: moveTier.label, moveRes, strategyTags });

  const card = {
    version: EXPLANATION_SCHEMA_VERSION,
    headline: `${bestmoveCn}：${purposeTag}`,
    summary: buildSummary({ sideName, bestCn: bestmoveCn, purposeTag, tierLabel: moveTier.label, line1 }),
    move: {
      side: sideName,
      bestmove,
      bestmoveCn,
      movedPiece: pieceName(moveRes.movedPiece),
      capture: moveRes.capturedPiece ? pieceName(moveRes.capturedPiece) : null,
    },
    evaluation: {
      bestScoreText: formatScore(line1?.score),
      scoreGapText: moveTier.delta12 == null ? '与第2选择分差暂不明确' : `与第2选择相差 ${moveTier.delta12 >= 0 ? '+' : ''}${moveTier.delta12.toFixed(2)} 分`,
      gapValue: moveTier.delta12,
    },
    sections: {
      purpose,
      initiative: initiativeText,
      ifNotPlay,
      risk,
      followUp,
      opponentCommon,
    },
    keywords,
    evidence: {
      mainLine: (line1?.pvCn || line1?.pv || []).slice(0, 8).join(' → '),
      alternativeMove: line2
        ? `${line2?.pvCn?.[0] || line2?.pv?.[0] || ''} | ${(line2?.pvCn || line2?.pv || []).slice(0, 6).join(' → ')}`
        : '无可靠第二候选',
      replyLine: replyAnalysis?.lines?.length
        ? replyAnalysis.lines.slice(0, 2).map((l) => (l.pvCn || l.pv || []).slice(0, 4).join(' → ')).join(' || ')
        : '未额外展开对手应对分析',
    },
  };

  return {
    card,
    strategy,
    context: {
      fen,
      postFen,
      turn,
      line1,
      line2,
      replyAnalysis,
      purposeTag,
      moveTier,
      positionAssessment,
      strategy,
      features: {
        ...boardFeatures,
        kingSafety: { red: side === 'r' ? kingSafetySide : kingSafetyEnemy, black: side === 'b' ? kingSafetySide : kingSafetyEnemy },
        structure: {
          weakWing: lineThemes.topAreas[0] || null,
          palacePressureOnBlack: side === 'r' ? palacePressureEnemy : palacePressureOnUs,
          palacePressureOnRed: side === 'b' ? palacePressureEnemy : palacePressureOnUs,
        },
      },
    },
  };
}

function renderExplanationText(card) {
  const lines = [];
  lines.push(`【规则版讲解】${card.headline}`);
  lines.push(card.summary);
  lines.push(`【目的】${card.sections.purpose}`);
  lines.push(`【先手点】${card.sections.initiative}`);
  lines.push(`【不走会】${card.sections.ifNotPlay}`);
  lines.push(`【风险】${card.sections.risk}`);
  lines.push(`【后续】${card.sections.followUp}`);
  const opp = card.sections.opponentCommon || [];
  if (opp[0]) lines.push(`【对手常见 1】${opp[0].title}：${opp[0].detail}`);
  if (opp[1]) lines.push(`【对手常见 2】${opp[1].title}：${opp[1].detail}`);
  return lines.join('\n');
}

module.exports = {
  EXPLANATION_SCHEMA_VERSION,
  EXPLANATION_SCHEMA,
  STRATEGY_SCHEMA_VERSION,
  STRATEGY_SCHEMA,
  FIELD_RULES,
  buildExplanationContext,
  renderExplanationText,
};
