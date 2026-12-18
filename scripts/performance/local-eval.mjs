// Evaluate local players with the shipped performance model.
// usage: node scripts/performance/local-eval.mjs <db-dir> <stockfish> [maxGamesPerPlayer]
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { Chess, parseUci, makeUci } from "chessops";
import { parsePgn } from "chessops/pgn";
import { makeSan, parseSan } from "chessops/san";

const [dbDir, enginePath, maxGamesArg, onlyPlayer] = process.argv.slice(2);
if (!dbDir || !enginePath)
  throw new Error("usage: node local-eval.mjs <db-dir> <stockfish> [maxGamesPerPlayer]");
const maxGames = Number(maxGamesArg ?? 8);
const model = JSON.parse(
  readFileSync(new URL("../../src/utils/performanceModel.json", import.meta.url), "utf8"),
);
const PRESSURE_SECONDS = 30,
  MIN_EFFECTIVE_MOVES = 8,
  RATING_FLOOR = 1200;
const PLAYERS = [
  { player: "HANYICHENG", file: "HANYICHENG_chesscom.pgn", tc: "600" },
  { player: "zhizhechess", file: "zhizhechess_chesscom.pgn", tc: "180+2" },
  { player: "Nana_Sakura", file: "/tmp/nana600.pgn", tc: "600" },
  { player: "miiiiiiinaaa", file: "miiiiiiinaaa_chesscom.pgn", tc: "600" },
];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const ep = (v) =>
  typeof v === "string"
    ? Number(v.slice(1)) > 0
      ? 100
      : 0
    : 100 / (1 + Math.exp(-0.00368208 * v));
const tempoOf = (t) => clamp(Math.log(t / 260) / Math.log(5), 0, 1);
const pressureWeight = (c) =>
  c == null || !Number.isFinite(c) ? 1 : clamp(c / (c + PRESSURE_SECONDS), 0.05, 1);
const effectiveSeconds = (tc) => {
  const m = /^(\d+)(?:\+(\d+))?$/.exec(tc.trim());
  return m ? Number(m[1]) + 40 * Number(m[2] ?? 0) : null;
};

function decisionOffset(o, tempo) {
  const m = o.gap === null ? model.single : model.multi;
  let offset =
    m.intercept +
    m.recapture * o.recapture +
    m.capture * o.capture +
    m.choices * o.choices +
    m.tempo * tempo;
  if (o.gap !== null) offset += o.gap * (m.gap + m.captureGap * o.capture + m.gapSquared * o.gap);
  return { offset, slope: m.rating };
}
function infer(decisions, observed, priorWeight = 2) {
  let evidence = 0;
  for (const d of decisions) evidence += d.weight;
  if (evidence < MIN_EFFECTIVE_MOVES) return null;
  const residual = (rating) => {
    let total = -observed - priorWeight * ((rating - 2100) / 1000);
    for (const { weight, offset, slope } of decisions)
      total += weight / (1 + Math.exp(-(offset + slope * ((rating - 2000) / 1000))));
    return total;
  };
  let lo = 0,
    hi = 3200;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (residual(mid) >= 0) lo = mid;
    else hi = mid;
  }
  return lo;
}
const display = (raw) =>
  raw !== null && Number.isFinite(raw) && raw >= RATING_FLOOR ? Math.round(raw / 25) * 25 : 0;

function loadGames(file, player, tc) {
  const text = readFileSync(file.startsWith("/") ? file : join(dbDir, file), "utf8");
  const games = [];
  for (const game of parsePgn(text)) {
    const h = game.headers;
    if (h.get("White") !== player && h.get("Black") !== player) continue;
    if (h.get("TimeControl") !== tc) continue;
    if ((h.get("Variant") ?? "Standard") !== "Standard") continue;
    const pos = Chess.default();
    const ucis = [],
      clocks = [];
    let bad = false;
    for (const node of game.moves.mainline()) {
      let clock = null;
      for (const comment of node.comments ?? []) {
        const m = /\[%clk (\d+):(\d+):(\d+)\]/.exec(comment);
        if (m) clock = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      }
      const mv = parseSan(pos, node.san);
      if (!mv) {
        bad = true;
        break;
      }
      let uci = makeUci(mv);
      if (node.san.startsWith("O-O"))
        uci =
          uci.slice(0, 2) +
          (node.san.startsWith("O-O-O") ? "c" : "g") +
          (pos.turn === "white" ? "1" : "8");
      ucis.push(uci);
      clocks.push(clock);
      pos.play(mv);
    }
    if (bad || ucis.length < 16) continue;
    games.push({
      color: h.get("White") === player ? "white" : "black",
      date: h.get("Date") ?? "",
      ucis,
      clocks,
    });
  }
  games.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return games.slice(0, maxGames);
}

function observe(game, ls) {
  const own = game.color === "white" ? 0 : 1;
  const pos = Chess.default();
  const prevSans = [];
  const out = [];
  for (let j = 0; j < game.ucis.length; j++) {
    const line = ls[j];
    const played = game.ucis[j];
    const p = pos;
    if (line && j % 2 === own) {
      const bestUci = line[1][0];
      const bestMove = parseUci(bestUci);
      const bestScore = line[1][1];
      const runnerScore = line[2] ? line[2][1] : null;
      const idx = line.slice(1).findIndex((e) => e[0] === played);
      let playedScore = null;
      if (idx !== -1) playedScore = line[idx + 1][1];
      else if (ls[j + 1]) {
        const next = ls[j + 1][1][1];
        playedScore = typeof next === "string" ? "#" + -Number(next.slice(1)) : -next;
      }
      if (bestMove && p.isLegal(bestMove) && playedScore !== null) {
        const best = ep(bestScore);
        const playedEp = ep(playedScore);
        if (playedEp <= best + 3) {
          let legal = 0;
          for (const [from, targets] of p.allDests()) {
            legal += targets.size();
            if (p.board.pawn.has(from)) {
              for (const to of targets) if (to < 8 || to >= 56) legal += 3;
            }
          }
          if (legal >= 2) {
            const loss = Math.max(0, best - playedEp);
            const weight = (1 - Math.abs(best - 50) / 50) ** 2 * pressureWeight(game.clocks[j]);
            const distance =
              best >= 50 && playedEp <= 50
                ? 0
                : Math.min(Math.abs(best - 50), Math.abs(playedEp - 50));
            const cost = (1 - distance / 50) ** 2 * (loss / (loss + 10));
            const san = makeSan(p, bestMove);
            const capture = san.includes("x");
            const prevMove = j > 0 ? parseUci(game.ucis[j - 1]) : null;
            const prevCapture = j > 0 && prevSans[j - 1]?.includes("x") ? prevMove.to : null;
            const recapture = capture && prevCapture === bestMove.to;
            let gap = null;
            if (runnerScore !== null) {
              const second = ep(runnerScore);
              if (second <= best) gap = Math.min(2, Math.log1p(best - second) / Math.log(11));
            }
            out.push({
              y: cost,
              w: weight,
              recapture: Number(recapture),
              capture: Number(capture),
              choices: (Math.min(55, legal) - 25) / 20,
              gap,
              phase: j < 20 ? "opening" : j < 60 ? "middlegame" : "endgame",
            });
          }
        }
      }
    }
    prevSans[j] = makeSan(pos, parseUci(played));
    pos.play(parseUci(played));
  }
  return out;
}

function startEngine() {
  const sf = spawn(enginePath, [], { stdio: ["pipe", "pipe", "inherit"] });
  const output = createInterface({ input: sf.stdout })[Symbol.asyncIterator]();
  const send = (cmd) => sf.stdin.write(cmd + "\n");
  async function until(prefix, onLine) {
    for (;;) {
      const { value, done } = await output.next();
      if (done) throw new Error("Engine exited before " + prefix);
      if (value.startsWith(prefix)) return;
      onLine?.(value);
    }
  }
  async function search(ucis) {
    send("position startpos moves " + ucis.join(" "));
    send("go depth 12");
    let result = null;
    await until("bestmove", (line) => {
      const match = line.match(
        /^info depth (\d+).*?multipv (\d+) score (cp|mate) (-?\d+) nodes \d+.*? pv (\w+)/,
      );
      if (!match) return;
      const [, depth, rank, type, score, uci] = match;
      if (rank === "1") result = [Number(depth)];
      if (result?.length === Number(rank) && result[0] === Number(depth))
        result.push([uci, type === "cp" ? Number(score) : "#" + score]);
    });
    if (!result || result[0] !== 12) throw new Error("Missing depth-12 score");
    return result;
  }
  return { sf, send, until, search };
}

const engine = startEngine();
engine.send("uci");
await engine.until("uciok");
for (const [name, value] of [
  ["Threads", 4],
  ["Hash", 128],
  ["MultiPV", 3],
])
  engine.send("setoption name " + name + " value " + value);
for (const cfg of PLAYERS) {
  if (onlyPlayer && cfg.player !== onlyPlayer) continue;
  const games = loadGames(cfg.file, cfg.player, cfg.tc);
  const eff = effectiveSeconds(cfg.tc);
  const tempo = eff == null ? 0.5 : tempoOf(eff);
  const allDecisions = [];
  let allObserved = 0;
  const perGame = [];
  const perGameEvidence = [];
  const perGameNoPrior = [];
  const perGameData = [];
  const openingEval = [];
  for (const game of games) {
    const ls = new Array(game.ucis.length).fill(null);
    for (let j = game.ucis.length - 1; j >= 0; j--)
      ls[j] = await engine.search(game.ucis.slice(0, j));
    const ownColor = game.color === "white" ? 0 : 1;
    const evalAfter = (ply) => {
      if (ply >= ls.length || !ls[ply]) return null;
      const e = ep(ls[ply][1][1]);
      return Math.round(ply % 2 === ownColor ? e : 100 - e);
    };
    openingEval.push(evalAfter(20));
    const obs = observe(game, ls);
    const decisions = obs.map((o) => ({
      ...decisionOffset(o, tempo),
      weight: o.w,
      y: o.y,
      phase: o.phase,
    }));
    const observed = obs.reduce((s, o) => s + o.w * o.y, 0);
    allDecisions.push(...decisions);
    allObserved += observed;
    const raw = infer(decisions, observed);
    perGame.push(raw === null ? null : Math.round(raw / 25) * 25);
    perGameEvidence.push(+decisions.reduce((s, d) => s + d.weight, 0).toFixed(1));
    const noPrior = infer(decisions, observed, 0);
    perGameNoPrior.push(noPrior === null ? null : Math.round(noPrior));
    perGameData.push({ decisions, observed });
  }
  const raw = infer(allDecisions, allObserved);
  const noPrior = infer(allDecisions, allObserved, 0);
  // Bootstrap over games: resample whole games with replacement, re-pool.
  const phases = { opening: [], middlegame: [], endgame: [] };
  for (const o of allDecisions) phases[o.phase].push(o);
  const byPhase = {};
  for (const [name, list] of Object.entries(phases)) {
    const ds = list;
    const observed = list.reduce((s, o) => s + o.weight * o.y, 0);
    const r = infer(ds, observed);
    const np = infer(ds, observed, 0);
    byPhase[name] = {
      decisions: list.length,
      evidence: +ds.reduce((s, d) => s + d.weight, 0).toFixed(1),
      raw: r === null ? null : Math.round(r),
      rawNoPrior: np === null ? null : Math.round(np),
    };
  }
  const boots = [];
  if (perGameData.length > 1) {
    for (let b = 0; b < 300; b++) {
      const ds = [];
      let ob = 0;
      for (let i = 0; i < perGameData.length; i++) {
        const k = Math.floor(Math.random() * perGameData.length);
        ds.push(...perGameData[k].decisions);
        ob += perGameData[k].observed;
      }
      const v = infer(ds, ob);
      if (v !== null) boots.push(v);
    }
    boots.sort((a, b) => a - b);
  }
  const q = (p) => (boots.length ? Math.round(boots[Math.floor(p * (boots.length - 1))]) : null);
  console.log(
    JSON.stringify({
      player: cfg.player,
      tc: cfg.tc,
      tempo: +tempo.toFixed(2),
      games: games.length,
      decisions: allDecisions.length,
      evidence: +allDecisions.reduce((s, d) => s + d.weight, 0).toFixed(2),
      raw: raw === null ? null : Math.round(raw),
      rawNoPrior: noPrior === null ? null : Math.round(noPrior),
      estimate: display(raw),
      boot90: [q(0.05), q(0.95)],
      perGame,
      perGameEvidence,
      perGameNoPrior,
      byPhase,
      openingEvalAfter10Moves: openingEval,
    }),
  );
}
engine.sf.stdin.end("quit\n");
