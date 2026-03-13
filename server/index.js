const path = require('node:path');
const express = require('express');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { analyzePosition } = require('./engine');
const { explainPosition } = require('./llm');
const { EXPLANATION_SCHEMA, STRATEGY_SCHEMA, FIELD_RULES } = require('./explanation');
const { annotateAnalysisWithChineseMoves } = require('./utils');

const app = express();

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    ts: new Date().toISOString(),
    node: process.version,
  });
});


app.get('/api/explanation_schema', (req, res) => {
  res.json({
    ok: true,
    version: EXPLANATION_SCHEMA.$id,
    schema: EXPLANATION_SCHEMA,
    strategySchema: STRATEGY_SCHEMA,
    fieldRules: FIELD_RULES,
  });
});



app.get('/api/strategy_schema', (req, res) => {
  res.json({
    ok: true,
    version: STRATEGY_SCHEMA.$id,
    schema: STRATEGY_SCHEMA,
    fieldRules: FIELD_RULES,
  });
});

app.post('/api/analyze', async (req, res) => {
  const fen = req.body?.fen;
  const depth = Number(req.body?.depth ?? 16);
  const multiPV = Number(req.body?.multiPV ?? 3);
  const movetimeMs = req.body?.movetimeMs != null ? Number(req.body.movetimeMs) : null;

  if (!fen || typeof fen !== 'string') {
    return res.status(400).json({ ok: false, error: '缺少 fen 字段' });
  }

  try {
    const rawAnalysis = await analyzePosition({ fen, depth, multiPV, movetimeMs });
    const analysis = annotateAnalysisWithChineseMoves(fen, rawAnalysis, { withColor: true });
    res.json({ ok: true, analysis });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

app.post('/api/explain', async (req, res) => {
  const fen = req.body?.fen;
  const analysis = req.body?.analysis;

  if (!fen || typeof fen !== 'string') {
    return res.status(400).json({ ok: false, error: '缺少 fen 字段' });
  }
  if (!analysis) {
    return res.status(400).json({ ok: false, error: '缺少 analysis 字段（先调用 /api/analyze）' });
  }

  try {
    const result = await explainPosition({ fen, analysis });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

// Single-call convenience endpoint (analyze -> explain)
app.post('/api/analyze_and_explain', async (req, res) => {
  const fen = req.body?.fen;
  const depth = Number(req.body?.depth ?? 16);
  const multiPV = Number(req.body?.multiPV ?? 3);
  const movetimeMs = req.body?.movetimeMs != null ? Number(req.body.movetimeMs) : null;

  if (!fen || typeof fen !== 'string') {
    return res.status(400).json({ ok: false, error: '缺少 fen 字段' });
  }

  try {
    const rawAnalysis = await analyzePosition({ fen, depth, multiPV, movetimeMs });
    const analysis = annotateAnalysisWithChineseMoves(fen, rawAnalysis, { withColor: true });
    const explanation = await explainPosition({ fen, analysis });
    res.json({ ok: true, analysis, explanation });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

const PORT = Number(process.env.PORT || 5173);
app.listen(PORT, () => {
  console.log(`✅ Server running: http://localhost:${PORT}`);
});
