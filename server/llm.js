const {
  EXPLANATION_SCHEMA,
  EXPLANATION_SCHEMA_VERSION,
  STRATEGY_SCHEMA_VERSION,
  buildExplanationContext,
  renderExplanationText,
} = require('./explanation');

function envNum(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function firstEnv(names) {
  for (const name of names) {
    const value = process.env[name];
    if (value != null && value !== '') return value;
  }
  return '';
}

function getLlmConfig() {
  return {
    provider: firstEnv(['LLM_PROVIDER', 'GEMINI_PROVIDER', 'OPENAI_PROVIDER']) || 'auto',
    baseUrl: firstEnv([
      'LLM_BASE_URL',
      'KIMI_BASE_URL',
      'MOONSHOT_BASE_URL',
      'GEMINI_BASE_URL',
      'OPENAI_BASE_URL',
    ]),
    apiKey: firstEnv([
      'LLM_API_KEY',
      'KIMI_API_KEY',
      'MOONSHOT_API_KEY',
      'GEMINI_API_KEY',
      'OPENAI_API_KEY',
    ]),
    model: firstEnv([
      'LLM_MODEL',
      'KIMI_MODEL',
      'KIMI_DEFAULT_MODEL',
      'MOONSHOT_MODEL',
      'GEMINI_MODEL',
      'GEMINI_DEFAULT_MODEL',
      'OPENAI_MODEL',
    ]),
  };
}

function normalizeOpenAIChatUrl(baseUrl) {
  const cleaned = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned;
  if (/\/v\d+(?:\.\d+)?\/chat\/completions$/i.test(cleaned)) return cleaned;
  if (/\/v\d+(?:\.\d+)?$/i.test(cleaned)) return `${cleaned}/chat/completions`;
  return `${cleaned}/v1/chat/completions`;
}

function shouldUseGeminiNative({ provider, baseUrl }) {
  if (String(provider || '').toLowerCase() === 'gemini') return true;
  const value = String(baseUrl || '').toLowerCase();
  if (!value) return false;
  return value.includes('generativelanguage.googleapis.com') && !value.includes('/openai');
}

function normalizeGeminiNativeUrl(baseUrl, model, apiKey) {
  const cleaned = String(baseUrl || '').trim().replace(/\/+$/, '');
  const encodedKey = encodeURIComponent(apiKey || '');

  if (/generatecontent/i.test(cleaned)) return cleaned.includes('?') ? cleaned : `${cleaned}?key=${encodedKey}`;
  if (/\/models\//i.test(cleaned)) return `${cleaned}:generateContent?key=${encodedKey}`;
  if (/\/v\d+(?:beta)?$/i.test(cleaned)) return `${cleaned}/models/${model}:generateContent?key=${encodedKey}`;
  return `${cleaned}/v1beta/models/${model}:generateContent?key=${encodedKey}`;
}

function combineMessagesForGemini(messages) {
  const systemParts = [];
  const userParts = [];
  for (const msg of messages || []) {
    if (!msg?.content) continue;
    if (msg.role === 'system') systemParts.push(msg.content);
    else userParts.push(`[${msg.role}]\n${msg.content}`);
  }
  const payload = {
    contents: [{ role: 'user', parts: [{ text: userParts.join('\n\n') }] }],
  };
  if (systemParts.length) payload.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  return payload;
}

async function callOpenAICompatibleChat({ baseUrl, apiKey, model, messages, temperature = 0.2, timeoutMs = 15000 }) {
  const url = normalizeOpenAIChatUrl(baseUrl);
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`LLM 请求失败：HTTP ${resp.status} ${resp.statusText}\n${text.slice(0, 500)}`);
    }
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('LLM 返回内容为空');
    return content;
  } finally {
    clearTimeout(t);
  }
}

async function callGeminiNative({ baseUrl, apiKey, model, messages, temperature = 0.2, timeoutMs = 15000 }) {
  const url = normalizeGeminiNativeUrl(baseUrl, model, apiKey);
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const payload = combineMessagesForGemini(messages);
    payload.generationConfig = { temperature };
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`Gemini 请求失败：HTTP ${resp.status} ${resp.statusText}\n${text.slice(0, 500)}`);
    }
    const data = await resp.json();
    const text = (data?.candidates?.[0]?.content?.parts || []).map((part) => part?.text || '').join('').trim();
    if (!text) throw new Error('Gemini 返回内容为空');
    return text;
  } finally {
    clearTimeout(t);
  }
}

function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('模型输出为空');
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch (_) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('无法从模型输出中解析 JSON');
  }
}

function normalizeModelCard(card, fallbackCard) {
  const safe = fallbackCard;
  const modelCard = card && typeof card === 'object' ? card : {};
  const opponentRaw = Array.isArray(modelCard?.sections?.opponentCommon) ? modelCard.sections.opponentCommon : safe.sections.opponentCommon;
  const opponentCommon = [0, 1].map((idx) => ({
    title: String(opponentRaw[idx]?.title || safe.sections.opponentCommon[idx]?.title || `${idx + 1})`),
    detail: String(opponentRaw[idx]?.detail || safe.sections.opponentCommon[idx]?.detail || ''),
  }));

  return {
    version: EXPLANATION_SCHEMA_VERSION,
    headline: String(modelCard.headline || safe.headline),
    summary: String(modelCard.summary || safe.summary),
    move: {
      side: safe.move.side,
      bestmove: safe.move.bestmove,
      bestmoveCn: safe.move.bestmoveCn,
      movedPiece: safe.move.movedPiece,
      capture: safe.move.capture,
    },
    evaluation: {
      bestScoreText: safe.evaluation.bestScoreText,
      scoreGapText: safe.evaluation.scoreGapText,
      gapValue: safe.evaluation.gapValue,
    },
    sections: {
      purpose: String(modelCard?.sections?.purpose || safe.sections.purpose),
      initiative: String(modelCard?.sections?.initiative || safe.sections.initiative),
      ifNotPlay: String(modelCard?.sections?.ifNotPlay || safe.sections.ifNotPlay),
      risk: String(modelCard?.sections?.risk || safe.sections.risk),
      followUp: String(modelCard?.sections?.followUp || safe.sections.followUp),
      opponentCommon,
    },
    keywords: Array.isArray(modelCard.keywords) && modelCard.keywords.length ? modelCard.keywords.map((v) => String(v)).slice(0, 8) : safe.keywords,
    evidence: safe.evidence,
  };
}

function buildCoachPrompt({ card, strategy, context }) {
  const facts = [
    `讲解目标：把 ${card.move.bestmoveCn} 解释成更像教棋老师的话。`,
    `我方：${card.move.side}`,
    `引擎评分：${card.evaluation.bestScoreText}；${card.evaluation.scoreGapText}`,
    `规则草稿 headline: ${card.headline}`,
    `规则草稿 summary: ${card.summary}`,
    `规则草稿 purpose: ${card.sections.purpose}`,
    `规则草稿 initiative: ${card.sections.initiative}`,
    `规则草稿 ifNotPlay: ${card.sections.ifNotPlay}`,
    `规则草稿 risk: ${card.sections.risk}`,
    `规则草稿 followUp: ${card.sections.followUp}`,
    `规则草稿 opponentCommon: ${JSON.stringify(card.sections.opponentCommon, null, 2)}`,
    `关键词: ${(card.keywords || []).join(' / ')}`,
    `主线证据: ${card.evidence.mainLine}`,
    `反事实证据: ${card.evidence.alternativeMove}`,
    `对手应对证据: ${card.evidence.replyLine}`,
    `内部标签: purposeTag=${context.purposeTag}, moveTier=${context.moveTier?.label || ''}, mode=${context.positionAssessment?.recommendedMode || ''}`,
    `局面阶段: ${strategy?.positionAssessment?.phase || ''}` ,
    `攻守模式: ${strategy?.positionAssessment?.recommendedMode || ''}`,
    `招法等级: ${strategy?.moveTier?.label || ''} / ${strategy?.moveTier?.tierReason || ''}`,
    strategy?.attackPlan?.enabled ? `进攻计划摘要: ${strategy.attackPlan.summary}` : '',
    strategy?.defensePlan?.enabled ? `防守计划摘要: ${strategy.defensePlan.summary}` : '',
  ].filter(Boolean).join('\n');

  const system = [
    '你是一位“象棋教练讲解器”，负责把引擎推荐走法讲成适合普通用户阅读的固定栏目。',
    '重要规则：',
    '1) 只能基于给定事实改写，不能凭空补战术、不能乱说必杀。',
    '2) 多用中文象棋记谱，少用 ICCS 坐标。',
    '3) 保留固定栏目：purpose / initiative / ifNotPlay / risk / followUp / opponentCommon。',
    '4) 语气像教练，不要过度夸张，不要写成长篇大论。每个栏目 1~3 句即可。',
    '5) opponentCommon 必须保留 2 条。',
    '6) 只输出 JSON，不要输出解释、不要加 markdown 代码块。',
    `JSON Schema（摘要）: ${JSON.stringify(EXPLANATION_SCHEMA)}`,
  ].join('\n');

  return {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: facts },
    ],
  };
}

async function explainPosition({ fen, analysis }) {
  const { provider, baseUrl, apiKey, model } = getLlmConfig();
  const { card: fallbackCard, strategy, context } = await buildExplanationContext({ fen, analysis });
  const fallbackText = renderExplanationText(fallbackCard);

  if (!baseUrl || !apiKey || !model) {
    return {
      mode: 'fallback',
      schemaVersion: EXPLANATION_SCHEMA_VERSION,
      card: fallbackCard,
      strategy,
      text: fallbackText,
    };
  }

  const temperature = envNum('LLM_TEMPERATURE', 0.2);
  const timeoutMs = envNum('LLM_TIMEOUT_MS', 15000);
  const { messages } = buildCoachPrompt({ card: fallbackCard, strategy, context });

  try {
    const rawText = shouldUseGeminiNative({ provider, baseUrl })
      ? await callGeminiNative({ baseUrl, apiKey, model, messages, temperature, timeoutMs })
      : await callOpenAICompatibleChat({ baseUrl, apiKey, model, messages, temperature, timeoutMs });
    const parsed = extractJson(rawText);
    const card = normalizeModelCard(parsed, fallbackCard);
    return {
      mode: 'llm',
      schemaVersion: EXPLANATION_SCHEMA_VERSION,
      card,
      strategy,
      text: renderExplanationText(card),
      rawText,
    };
  } catch (e) {
    return {
      mode: 'fallback',
      schemaVersion: EXPLANATION_SCHEMA_VERSION,
      card: fallbackCard,
      strategy,
      text: `${fallbackText}\n\n（LLM 调用失败，已退回规则草稿：${String(e.message || e)}）`,
    };
  }
}

module.exports = {
  explainPosition,
  normalizeOpenAIChatUrl,
  normalizeGeminiNativeUrl,
};
