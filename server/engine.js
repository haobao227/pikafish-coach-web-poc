const { spawn } = require('node:child_process');
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');

const { projectRoot, normalizeFenTurn } = require('./utils');

function resolvePathMaybeRelative(p) {
  if (!p) return null;
  if (path.isAbsolute(p)) return p;
  return path.join(projectRoot(), p);
}

function defaultEngineNameForPlatform() {
  return process.platform === 'win32' ? 'pikafish.exe' : 'pikafish';
}

function parseInfoLine(line) {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== 'info') return null;

  const info = {
    raw: line,
    multipv: 1,
    pv: [],
    score: null,
  };

  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    switch (t) {
      case 'depth':
        info.depth = Number(tokens[i + 1]); i += 1; break;
      case 'seldepth':
        info.seldepth = Number(tokens[i + 1]); i += 1; break;
      case 'multipv':
        info.multipv = Number(tokens[i + 1]); i += 1; break;
      case 'nodes':
        info.nodes = Number(tokens[i + 1]); i += 1; break;
      case 'nps':
        info.nps = Number(tokens[i + 1]); i += 1; break;
      case 'time':
        info.timeMs = Number(tokens[i + 1]); i += 1; break;
      case 'score': {
        const type = tokens[i + 1];
        const value = tokens[i + 2];
        info.score = { type, value: Number(value) };
        i += 2;
        break;
      }
      case 'pv':
        info.pv = tokens.slice(i + 1);
        i = tokens.length;
        break;
      default:
        break;
    }
  }
  return info;
}

async function analyzePosition({
  fen,
  depth = 16,
  multiPV = 3,
  movetimeMs = null,
  threads = Number(process.env.PIKAFISH_THREADS || 1),
  hashMb = Number(process.env.PIKAFISH_HASH || 128),
} = {}) {
  const root = projectRoot();

  const enginePath = resolvePathMaybeRelative(
    process.env.PIKAFISH_PATH || path.join('engine', defaultEngineNameForPlatform())
  );

  if (!enginePath || !fs.existsSync(enginePath)) {
    const hint = [
      '找不到 Pikafish 引擎可执行文件。',
      `当前尝试路径: ${enginePath}`,
      '解决：把 pikafish 可执行文件放到 ./engine/ 目录，或在 .env 里设置 PIKAFISH_PATH=绝对路径/相对路径',
    ].join('\n');
    throw new Error(hint);
  }

  const evalFile = resolvePathMaybeRelative(process.env.PIKAFISH_EVALFILE || path.join('engine', 'pikafish.nnue'));

  if (!evalFile || !fs.existsSync(evalFile)) {
    const hint = [
      '找不到 pikafish.nnue（NNUE 权重文件）。',
      `当前尝试路径: ${evalFile}`,
      '解决：把 pikafish.nnue 放到 ./engine/ 目录，或在 .env 里设置 PIKAFISH_EVALFILE=绝对路径/相对路径',
    ].join('\n');
    throw new Error(hint);
  }

  const fenForEngine = normalizeFenTurn(fen, 'engine');

  const child = spawn(enginePath, [], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const rle = readline.createInterface({ input: child.stderr });

  let engineName = null;
  let engineAuthor = null;

  const linesByMulti = new Map();
  let bestmove = null;

  const events = [];
  function pushEvent(type, payload) {
    events.push({ t: Date.now(), type, ...payload });
  }

  rle.on('line', (line) => pushEvent('stderr', { line }));

  let closed = false;
  let exitCode = null;
  child.on('exit', (code) => {
    exitCode = code;
  });
  child.on('close', () => {
    closed = true;
  });

  function send(cmd) {
    pushEvent('send', { cmd });
    child.stdin.write(cmd + '\n');
  }

  function waitFor(predicate, { timeoutMs = 8000, onLine } = {}) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          reject(new Error(`等待引擎响应超时（${timeoutMs}ms）`));
        }
      }, 100);

      const handler = (line) => {
        try {
          if (onLine) onLine(line);
          if (predicate(line)) {
            rl.off('line', handler);
            clearInterval(timer);
            resolve(line);
          }
        } catch (e) {
          rl.off('line', handler);
          clearInterval(timer);
          reject(e);
        }
      };

      rl.on('line', handler);
    });
  }

  function onSearchLine(line) {
    if (line.startsWith('info ')) {
      const info = parseInfoLine(line);
      if (!info) return;
      const prev = linesByMulti.get(info.multipv);
      if (!prev || (info.depth ?? 0) >= (prev.depth ?? 0)) {
        linesByMulti.set(info.multipv, info);
      }
    }
    if (line.startsWith('bestmove ')) {
      const parts = line.trim().split(/\s+/);
      bestmove = parts[1] || null;
    }
    if (line.startsWith('id name ')) {
      engineName = line.slice('id name '.length).trim();
    }
    if (line.startsWith('id author ')) {
      engineAuthor = line.slice('id author '.length).trim();
    }
  }

  const SEARCH_TIMEOUT_MS = 30000;
  const HARD_TIMEOUT_MS = movetimeMs ? Math.max(movetimeMs + 5000, SEARCH_TIMEOUT_MS) : SEARCH_TIMEOUT_MS;

  try {
    send('uci');
    await waitFor((l) => l.trim() === 'uciok', { timeoutMs: 8000, onLine: onSearchLine });

    if (threads) send(`setoption name Threads value ${threads}`);
    if (hashMb) send(`setoption name Hash value ${hashMb}`);
    if (multiPV) send(`setoption name MultiPV value ${multiPV}`);
    send(`setoption name EvalFile value ${evalFile}`);

    send('isready');
    await waitFor((l) => l.trim() === 'readyok', { timeoutMs: 8000, onLine: onSearchLine });

    send('ucinewgame');
    send('isready');
    await waitFor((l) => l.trim() === 'readyok', { timeoutMs: 8000, onLine: onSearchLine });

    send(`position fen ${fenForEngine}`);

    if (movetimeMs && Number(movetimeMs) > 0) {
      send(`go movetime ${Number(movetimeMs)}`);
    } else {
      send(`go depth ${Number(depth)}`);
    }

    await waitFor((l) => l.startsWith('bestmove '), { timeoutMs: HARD_TIMEOUT_MS, onLine: onSearchLine });

    send('stop');
    send('quit');
  } finally {
    setTimeout(() => {
      if (!closed) {
        try { child.kill('SIGKILL'); } catch (_) {}
      }
    }, 2000);
  }

  const lines = Array.from(linesByMulti.values())
    .sort((a, b) => (a.multipv ?? 1) - (b.multipv ?? 1))
    .map((l) => ({
      multipv: l.multipv ?? 1,
      depth: l.depth ?? null,
      seldepth: l.seldepth ?? null,
      score: l.score ?? null,
      nodes: l.nodes ?? null,
      nps: l.nps ?? null,
      timeMs: l.timeMs ?? null,
      pv: Array.isArray(l.pv) ? l.pv : [],
      raw: l.raw,
    }));

  return {
    engine: {
      name: engineName,
      author: engineAuthor,
      path: enginePath,
      evalFile,
      threads,
      hashMb,
    },
    input: { fen, fenForEngine, depth, multiPV, movetimeMs },
    bestmove,
    lines,
    exitCode,
    // events,
  };
}

module.exports = {
  analyzePosition,
  parseInfoLine,
};
