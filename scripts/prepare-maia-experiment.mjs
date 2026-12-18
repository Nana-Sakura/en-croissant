import { readFileSync } from "node:fs";
import { INITIAL_FEN } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import { createServer } from "vite";

const [file, player, eloArg, speed = "rapid"] = process.argv.slice(2);
const elo = Number(eloArg);
if (
  file === "--help" ||
  !file ||
  !player ||
  !["rapid", "blitz", "classical", "bullet", "ultra_bullet"].includes(speed) ||
  !Number.isSafeInteger(elo) ||
  elo <= 0 ||
  elo > 0xffffffff
) {
  console.error(`Generate the input for the offline Maia-3 sampling comparison.

  node scripts/prepare-maia-experiment.mjs games.pgn PLAYER LICHESS_ELO [SPEED] > /tmp/maia-experiment.json

Use an explicit rating band for both players in Maia. Keep any PGN clock comments.
SPEED defaults to rapid.
In src-tauri, set these variables to absolute paths before running the comparison.

  export TRAINING_MAIA_INPUT=/tmp/maia-experiment.json
  export TRAINING_TEST_ENGINE=/path/to/stockfish
  export TRAINING_MAIA_ENGINE=/path/to/maia-cpu-wrapper
  cargo test chess::training::maia_experiment::run_maia_experiment -- --ignored --nocapture

The wrapper should exec the locally installed maia3-uci with --model 5m,
--checkpoint-path pointing to a downloaded checkpoint, --device cpu, --no-use-amp,
and --use-uci-history. The regular and Maia runs use the training diagnosis
budget. An expanded Stockfish run uses the measured Maia-assisted wall time
to screen more positions. The report compares coverage and confirmed losses
against deeper Stockfish searches of the shared candidate pool.`);
  process.exit(file === "--help" ? 0 : 1);
}

const server = await createServer({
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const { reviewTrainingGame, sampleTrainingGame, trainingTimingGroup, TRAINING_GAME_LIMIT } =
    await server.ssrLoadModule("/src/utils/trainingReview.ts");
  const reviews = parsePgn(readFileSync(file, "utf8")).flatMap(({ headers, moves }, index) => {
    const game = {
      id: index,
      fen: headers.get("FEN") ?? INITIAL_FEN,
      event: headers.get("Event") ?? "",
      site: headers.get("Site") ?? "",
      date: headers.get("UTCDate") ?? headers.get("Date"),
      time: headers.get("UTCTime") ?? headers.get("Time"),
      white: headers.get("White") ?? "",
      black: headers.get("Black") ?? "",
      result: headers.get("Result") ?? "*",
      time_control: headers.get("TimeControl"),
      moves: [...moves.mainline()]
        .map(
          ({ san, comments }, i) =>
            `${Math.floor(i / 2) + 1}${i % 2 ? "..." : "."} ${san} ${(comments ?? []).map((c) => `{${c}}`).join(" ")}`,
        )
        .join(" "),
    };
    if (headers.get("Variant") && headers.get("Variant") !== "Standard") return [];
    return reviewTrainingGame(game, { file, player }, speed) ?? [];
  });
  const stamp = ({ game }) => `${game.date ?? ""} ${game.time ?? ""}`;
  reviews.sort((a, b) => stamp(b).localeCompare(stamp(a)) || b.timedMoves - a.timedMoves);
  const games = [];
  const seen = new Set();
  for (const review of reviews) {
    if (seen.has(review.identity)) continue;
    seen.add(review.identity);
    const sample = sampleTrainingGame(review);
    if (!sample) continue;
    games.push({
      input: sample.input,
      preferBookDeparture: sample.preferBookDeparture,
      timing: Object.fromEntries(
        sample.review.decisions
          .filter(({ ply }) => sample.nonForced.has(ply))
          .map(({ ply, timing }) => [ply, trainingTimingGroup(timing, review.initial)]),
      ),
    });
    if (games.length === TRAINING_GAME_LIMIT) break;
  }
  if (!games.length) throw new Error(`No supported ${speed} games found for ${player}`);
  process.stdout.write(`${JSON.stringify({ elo, games })}\n`);
} finally {
  await server.close();
}
