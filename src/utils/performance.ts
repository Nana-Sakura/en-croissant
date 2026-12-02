import type { Color } from "chessops";
import type { ScoreValue } from "@/bindings";
import type { MoveEvaluation } from "./classification";
import { getWinChance } from "./score";

interface PerformanceRatingInput {
    moves: readonly MoveEvaluation[];
    color: Color;
    ownElo?: number | null;
}

const MIN_ELO = 100;
const MAX_ELO = 3500;
const MIN_EFFECTIVE_MOVES = 8;
const REFERENCE_ELO = 1600;
const REFERENCE_LOSS = 5;
const REFERENCE_MOVES = 16;
const LOSS_OFFSET = 2;
const RATING_PRIOR_MOVES = 2;
const MAX_RATING_ADJUSTMENT = 100;

function expectedPoints(score: ScoreValue, color: Color): number | null {
    if (!Number.isFinite(score.value) || score.type === "dtz") return null;
    const value = color === "white" ? score.value : -score.value;
    if (score.type === "mate") return value > 0 ? 100 : value < 0 ? 0 : null;
    return getWinChance(value);
}

/** Estimate single-game performance from paired evaluations, with an optional PGN rating. */
export function estimatePerformanceRating({ moves, color, ownElo }: PerformanceRatingInput): number {
    let effectiveMoves = 0;
    let weightedLoss = 0;
    for (const move of moves) {
        const best = expectedPoints(move.best, color);
        const played = expectedPoints(move.played, color);
        // Large improvements over the engine's best line signal inconsistent searches.
        if (best === null || played === null || played > best + 3) continue;

        const crossesEquality = best >= 50 && played <= 50;
        const distanceFromEquality = Math.min(Math.abs(best - 50), Math.abs(played - 50));
        const weight = crossesEquality ? 1 : (1 - distanceFromEquality / 50) ** 2;
        effectiveMoves += weight;
        weightedLoss += weight * Math.max(0, best - played);
    }
    if (effectiveMoves < MIN_EFFECTIVE_MOVES) return 0;

    // Smooth short samples toward the same reference loss for every player.
    const smoothedLoss =
        (weightedLoss + REFERENCE_MOVES * REFERENCE_LOSS) / (effectiveMoves + REFERENCE_MOVES);
    // Provisional curve in expected-score percentage points. The offset keeps near-perfect games finite.
    const moveEstimate =
        REFERENCE_ELO + 1000 * Math.log2((REFERENCE_LOSS + LOSS_OFFSET) / (smoothedLoss + LOSS_OFFSET));
    const baseline = Math.max(MIN_ELO, Math.min(MAX_ELO, moveEstimate));

    let adjusted = baseline;
    if (ownElo != null && Number.isFinite(ownElo) && ownElo >= MIN_ELO && ownElo <= MAX_ELO) {
        const ratingWeight = RATING_PRIOR_MOVES / (effectiveMoves + RATING_PRIOR_MOVES);
        const adjustment = (ownElo - baseline) * ratingWeight;
        adjusted += Math.max(-MAX_RATING_ADJUSTMENT, Math.min(MAX_RATING_ADJUSTMENT, adjustment));
    }
    return Math.round(adjusted / 25) * 25;
}
