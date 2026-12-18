// Build the per-decision observations used to fit the performance model.
// usage: node scripts/performance/observations.mjs <calibration-dir>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chess, parseUci } from "chessops";
import { makeSan } from "chessops/san";

const dir = process.argv[2];
if (!dir) throw new Error("Expected the calibration directory");

const games = JSON.parse(readFileSync(join(dir, "games-calibration.json"), "utf8"));
const lines = new Map(
  readFileSync(join(dir, "d12-calibration.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const row = JSON.parse(line);
      return [row.key, row.lines];
    }),
);

const expectedPoints = (value) =>
  typeof value === "string"
    ? Number(value.slice(1)) > 0
      ? 100
      : 0
    : 100 / (1 + Math.exp(-0.00368208 * value));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const tempo = (seconds) => clamp(Math.log(seconds / 260) / Math.log(5), 0, 1);

const observations = [];
for (const game of games) {
  const searches = lines.get(game.key);
  const pos = Chess.default();
  const previousSans = [];
  for (let j = 0; j < game.moves.length; j++) {
    const search = searches?.[j];
    const played = game.moves[j];
    if (search) {
      const bestUci = search[1][0];
      const bestMove = parseUci(bestUci);
      const bestScore = search[1][1];
      const runnerUp = search[2] ? search[2][1] : null;
      const index = search.slice(1).findIndex((entry) => entry[0] === played);
      let playedScore = null;
      if (index !== -1) playedScore = search[index + 1][1];
      else if (searches[j + 1]) {
        const next = searches[j + 1][1][1];
        playedScore = typeof next === "string" ? `#${-Number(next.slice(1))}` : -next;
      }
      if (bestMove && pos.isLegal(bestMove) && playedScore !== null) {
        const best = expectedPoints(bestScore);
        const playedPoints = expectedPoints(playedScore);
        if (playedPoints <= best + 3) {
          let legal = 0;
          for (const [from, targets] of pos.allDests()) {
            legal += targets.size();
            if (pos.board.pawn.has(from)) {
              for (const to of targets) {
                if (to < 8 || to >= 56) legal += 3;
              }
            }
          }
          if (legal >= 2) {
            const loss = Math.max(0, best - playedPoints);
            const weight = (1 - Math.abs(best - 50) / 50) ** 2;
            const distance =
              best >= 50 && playedPoints <= 50
                ? 0
                : Math.min(Math.abs(best - 50), Math.abs(playedPoints - 50));
            const cost = (1 - distance / 50) ** 2 * (loss / (loss + 10));
            const san = makeSan(pos, bestMove);
            const capture = san.includes("x");
            const previousMove = j > 0 ? parseUci(game.moves[j - 1]) : null;
            const previousCapture =
              j > 0 && previousSans[j - 1]?.includes("x") ? previousMove.to : null;
            const recapture = capture && previousCapture === bestMove.to;
            let gap = null;
            if (runnerUp !== null) {
              const second = expectedPoints(runnerUp);
              if (second <= best) {
                gap = Math.min(2, Math.log1p(best - second) / Math.log(11));
              }
            }
            const mover = j % 2;
            const rating = game.ratings[mover] ?? game.tags?.[mover];
            const clock = game.clocks?.[j] ?? null;
            const prior = j >= 2 ? game.clocks?.[j - 2] : null;
            const before = prior !== null ? prior + (game.inc ?? 0) : (game.base ?? null);
            observations.push({
              key: game.key,
              fold: game.fold,
              time: game.time,
              base: game.base,
              inc: game.inc,
              tempo: tempo(game.time),
              j,
              mover,
              rating,
              y: cost,
              w: weight,
              loss,
              recapture: Number(recapture),
              capture: Number(capture),
              choices: (Math.min(55, legal) - 25) / 20,
              gap,
              clock,
              think: before != null && clock != null ? Math.max(0, before - clock) : null,
            });
          }
        }
      }
    }
    previousSans[j] = makeSan(pos, parseUci(played));
    pos.play(parseUci(played));
  }
}

writeFileSync(join(dir, "obs2.json"), JSON.stringify(observations));
console.log(
  "observations",
  observations.length,
  "withClock",
  observations.filter((o) => o.clock != null).length,
);
