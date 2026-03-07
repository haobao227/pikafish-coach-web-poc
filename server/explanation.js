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

const EXPLANATION_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'coach_explanation_v1',
  type: 'object',
  additionalProperties: false,
  required: [
    'version',
    'headline',
    'summary',
    'move',
    'evaluation',
    'sections',
    'keywords',
    'evidence',
  ],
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
    keywords: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 8,
    },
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

const FIELD_RULES = [
  {
    field: 'headline',
    rule: '由 bestmove 中文记谱 + 目的短语组成，控制在 22 字内，适合作为回合标题。',
    source: 'bestmoveCn, purposeTag',
  },
  {
    field: 'summary',
    rule: '用一句人话概括本手核心价值，优先写“先做什么，再图什么”。',
    source: 'purposeTag, scoreGap, mainLine',
  },
  {
    field: 'sections.purpose',
    rule: '根据吃子 / 调线 / 压进 / 补位 / 挺兵等标签生成“目的”。',
    source: 'move shape, moved piece, capture fact',
  },
  {
    field: 'sections.initiative',
    rule: '根据第一候选与第二候选分差，判断是否为明显先手点、顺手先手点或稳健手。',
    source: 'line1 score, line2 score',
  },
  {
    field: 'sections.ifNotPlay',
    rule: '用第二候选或自然缓手构造反事实比较，说明“不走会失去什么”。',
    source: 'line2 first move, score gap, line2 pv',
  },
  {
    field: 'sections.risk',
    rule: '根据本手是否直接得子、是否深入前线、是否偏保守，提示本手代价与后续要求。',
    source: 'capture fact, moved piece type, move distance',
  },
  {
    field: 'sections.followUp',
    rule: '从主线的第 2~4 手抽取“对手应对 + 我方衔接”，写成下一步计划。',
    source: 'main pv',
  },
  {
    field: 'sections.opponentCommon',
    rule: '在最佳着法落子后的局面再次分析，取对手 MultiPV 前两条作为“对手常见 1/2”。',
    source: 'reply analysis after bestmove',
  },
  {
    field: 'keywords',
    rule: '按标签输出 3~6 个短词，供 UI 作为讲解脉络与后续筛选。',
    source: 'purposeTag, initiativeLevel, riskTag',
  },
  {
    field: 'evidence.*',
    rule: '保留主线、反事实线、对手应对线，用于调试和校验讲解是否飘。',
    source: 'line1 pvCn, line2 pvCn, reply pvCn',
  },
];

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

function scoreGap(line1, line2) {
  const a = scoreToNumber(line1?.score);
  const b = scoreToNumber(line2?.score);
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

function initiativeLabel(gap) {
  if (gap == null) return '稳健手';
  if (gap >= 0.3) return '明显先手点';
  if (gap >= 0.12) return '顺手先手点';
  return '稳健手';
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

function buildSummary({ sideName, bestCn, purposeTag, initiative, line1 }) {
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
  return `${map[purposeTag] || map['调整子力']} 当前引擎评价 ${scoreText}，大致可归到“${initiative}”。`;
}

function buildInitiativeText({ initiative, gap, bestCn, line2 }) {
  const gapText = gap == null ? '分差暂不明显' : `与第 2 选择大约拉开 ${(gap >= 0 ? '+' : '') + gap.toFixed(2)} 分`;
  const altCn = line2?.pvCn?.[0] || line2?.pv?.[0] || '另一手自然下法';
  if (initiative === '明显先手点') {
    return `${bestCn}属于当前局面里比较硬的先手点，${gapText}。换成 ${altCn} 这类走法，节奏感会立刻变弱。`;
  }
  if (initiative === '顺手先手点') {
    return `${bestCn}不是唯一一手，但它最顺手，${gapText}。它的好处是先把主动权攥在自己手里。`;
  }
  return `${bestCn}更像一手稳健处理。${gapText}，说明它的价值主要在于“更顺、更不拧巴”，而不是立刻拉开巨大的数值差。`;
}

function buildIfNotPlayText({ line1, line2 }) {
  const bestScore = formatScore(line1?.score);
  if (!line2) {
    return `当前引擎没有给出足够可靠的第二候选，至少说明主线 ${line1?.pvCn?.[0] || line1?.pv?.[0] || '这一手'} 在实战上最不容易出问题。`;
  }
  const alt = line2?.pvCn?.[0] || line2?.pv?.[0] || '另一手';
  const altScore = formatScore(line2?.score);
  const mainTail = (line1?.pvCn || line1?.pv || []).slice(1, 4).join(' → ');
  const altTail = (line2?.pvCn || line2?.pv || []).slice(1, 4).join(' → ');
  return `如果这一步不走主线，而是改下 ${alt}，引擎大致会从 ${bestScore} 退到 ${altScore}。直观理解就是：主线后面更容易顺到 ${mainTail || '己方熟悉的节奏'}，而替代线往往会把局面带去 ${altTail || '更拧巴的变化'}。`;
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
    return `主线衔接通常是：先走 ${bestCn}，若对手多半 ${opp} 来顶，你方再用 ${us}${next ? `，继续把局面往 ${next} 这类节奏里推进` : '，把先手继续往前拱' }。`;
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

function buildKeywords({ purposeTag, initiative, moveRes }) {
  const out = new Set();
  out.add(purposeTag);
  out.add(initiative);
  if (moveRes.capturedPiece) out.add('得子');
  const type = pieceType(moveRes.movedPiece);
  if (type === 'r' || type === 'c') out.add('重子线路');
  if (type === 'n') out.add('调马');
  if (type === 'p') out.add('抢位');
  if (type === 'a' || type === 'b') out.add('补形');
  out.add('后续衔接');
  return Array.from(out).slice(0, 6);
}

async function buildExplanationContext({ fen, analysis }) {
  const { placement, turn } = parseFen(fen);
  const board = parsePlacementToBoard(placement);
  const bestmove = analysis?.bestmove;
  if (!bestmove) throw new Error('analysis.bestmove 为空，无法生成讲解');

  const moveRes = applyMove(board, bestmove);
  const bestmoveCn = analysis?.bestmoveCn || moveToChinese(board, turn, bestmove, { withColor: true });
  const line1 = analysis?.lines?.[0] || null;
  const line2 = analysis?.lines?.[1] || null;
  const gap = scoreGap(line1, line2);
  const purposeTag = purposeTagFromMove(moveRes);
  const initiative = initiativeLabel(gap);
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

  const sideName = turn === 'r' ? '红方' : '黑方';
  const purpose = buildPurposeText({ bestCn: bestmoveCn, moveRes, purposeTag });
  const initiativeText = buildInitiativeText({ initiative, gap, bestCn: bestmoveCn, line2 });
  const ifNotPlay = buildIfNotPlayText({ line1, line2 });
  const risk = buildRiskText({ moveRes, purposeTag, replyAnalysis });
  const followUp = buildFollowUpText({ line1, bestCn: bestmoveCn });
  const opponentCommon = buildOpponentCommon({ replyAnalysis, line1 });
  const keywords = buildKeywords({ purposeTag, initiative, moveRes });

  const card = {
    version: EXPLANATION_SCHEMA_VERSION,
    headline: `${bestmoveCn}：${purposeTag}`,
    summary: buildSummary({ sideName, bestCn: bestmoveCn, purposeTag, initiative, line1 }),
    move: {
      side: sideName,
      bestmove,
      bestmoveCn,
      movedPiece: pieceName(moveRes.movedPiece),
      capture: moveRes.capturedPiece ? pieceName(moveRes.capturedPiece) : null,
    },
    evaluation: {
      bestScoreText: formatScore(line1?.score),
      scoreGapText: gap == null ? '与第2选择分差不明显' : `比第2选择 ${(gap >= 0 ? '+' : '') + gap.toFixed(2)} 分`,
      gapValue: gap,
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
    context: {
      fen,
      postFen,
      turn,
      line1,
      line2,
      replyAnalysis,
      purposeTag,
      initiative,
    },
  };
}

function renderExplanationText(card) {
  const lines = [];
  lines.push(`【一句话总结】${card.summary}`);
  lines.push(`【目的】${card.sections.purpose}`);
  lines.push(`【先手点】${card.sections.initiative}`);
  lines.push(`【不走会】${card.sections.ifNotPlay}`);
  lines.push(`【风险】${card.sections.risk}`);
  lines.push(`【后续】${card.sections.followUp}`);
  lines.push(`【对手常见】1. ${card.sections.opponentCommon[0]?.title}：${card.sections.opponentCommon[0]?.detail}`);
  lines.push(`2. ${card.sections.opponentCommon[1]?.title}：${card.sections.opponentCommon[1]?.detail}`);
  lines.push(`【关键词】${(card.keywords || []).join(' / ')}`);
  return lines.join('\n');
}

module.exports = {
  EXPLANATION_SCHEMA_VERSION,
  EXPLANATION_SCHEMA,
  FIELD_RULES,
  buildExplanationContext,
  renderExplanationText,
};
