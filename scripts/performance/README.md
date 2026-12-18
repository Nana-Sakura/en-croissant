# Performance Elo calibration

The runtime model lives in `src/utils/performanceModel.json` and is consumed by
`src/utils/performance.ts`. These scripts rebuild the calibration data and the
model. They are research tooling: Node 22+, `chessops` from this repository, and
`duckdb`, `zstd` and `unzip` on the PATH. They are not type-checked by
`tsconfig` (`include` only covers `src/`).

## Model

Each analyzed decision produces two observations:

- `y`: expected-score cost relative to the engine's first choice,
  `(1 - distance/50)^2 * loss / (loss + 10)`.
- `w`: contestedness `(1 - |best - 50|/50)^2` multiplied by the time-pressure
  weight for the mover's remaining clock:
  `clamp(clock / (clock + 30), 0.05, 1)`; a missing clock has weight 1.

Features are the rating term `(rating - 2000) / 1000`, `recapture`, `capture`,
`choices` (legal-move count, promotions counted as four), `tempo`
(`log(initial + 40 * increment) / log(5)`, clamped to 0..1). When the engine
reports a runner-up line, the observation uses the `multi` model and adds the
runner-up gap, `gap`, `gap * capture` and `gap^2`; without one it uses
`single`. Coefficients are fitted by weighted logistic regression with an L2
penalty of 0.5.

At inference time the overall rating solves
`sum(w * sigmoid(offset + slope * (rating - 2000) / 1000)) = sum(w * y)`
with a prior `2 * (rating - 2100) / 1000`, by binary search in [0, 3200].
At least 8 total evidence weight is required. Per-phase and per-player
estimates use the same solver. Phase estimates below 1200 are hidden; the
pooled overall estimate is kept below 1200 because it uses every decision,
but values below 1200 are outside the calibrated range.

Single-game estimates are deliberately shrunk toward 2100 by that prior. On the
calibration folds, lowering the prior reduces the single-game bias but costs
accuracy (dev/test MAE, single | pooled): prior 1 → 275/264 | 206/196, prior 2
→ 263/252 | 186/188. The shipped value is 2.

## Player estimate modes

The desktop app offers quick, standard and high-accuracy modes that analyze
up to 4, 8 and 16 recent eligible games. The last estimate and selected mode
are stored in the app's local storage and restored on restart; individual
game analyses are cached for the current session. The model and its depth 12,
MultiPV 3 settings do not change between modes, so more games add evidence
rather than changing the measurement.

## Data

Put the four source files in a working directory:

- `april.zst`: FIDE World Cadet & Youth Rapid & Blitz Championships 2025
  broadcast PGNs.
- `rapid.zip`, `blitz.zip`: the 2025 world rapid/blitz PGNs.
- `ratings.parquet`: FIDE rating lists for 2025-04 and 2025-12.

Only numeric FIDE IDs and ratings are used; players are hashed in the output.

## Pipeline

From the repository root:

1. `node scripts/performance/prepare.mjs <work-dir>`
   - keeps games where both players have a FIDE ID and a monthly rating,
     effective time `initial + 40 * increment` in 260..1500 seconds, deduplicates
     by move list, and splits players into train/dev/test/external folds;
   - writes `<work-dir>/games-calibration.json` (SAN move list, clock comments,
     ratings, time controls, folds).
2. `node scripts/performance/search.mjs <work-dir> <stockfish>`
   - analyses each decision position at depth 12, MultiPV 3, one thread;
   - writes `<work-dir>/d12-calibration.jsonl` (resumable, keyed by game).
3. `node scripts/performance/observations.mjs <work-dir>`
   - writes `<work-dir>/obs2.json` with one row per usable decision.
4. `node scripts/performance/fit.mjs <work-dir> [--write]`
   - fits the shipped configuration, prints the coefficients and dev/test
     metrics, and with `--write` updates `src/utils/performanceModel.json`.

`node scripts/performance/local-eval.mjs <pgn-dir> <stockfish>` is a separate
smoke tool that runs the same model over local player PGN exports.

## Current calibration results

`fit.mjs` reproduces the committed coefficients exactly. With the 2025 data and
the shipped prior of 2:

| fold     | single games                          | pooled players                       |
| -------- | ------------------------------------- | ------------------------------------ |
| dev      | n=496, MAE 263, bias -162, corr 0.373 | n=109, MAE 186, bias 4, corr 0.672   |
| test     | n=508, MAE 252, bias -172, corr 0.457 | n=111, MAE 188, bias -54, corr 0.687 |
| external | n=215, MAE 214, bias 64, corr 0.472   | n=215, MAE 214, bias 64, corr 0.472  |

`local-eval.mjs` also evaluates specific local players against the shipped
model; that script is not part of the automated test suite.
