import { minMax } from "@tiptap/react";
import type { Chess, Color } from "chessops";
import { match } from "ts-pattern";
import type { BestMoves, Score, ScoreValue } from "@/bindings";
import type { Annotation } from "./annotation";
import { positionFromFen } from "./chessops";

export const INITIAL_SCORE: Score = {
    value: {
        type: "cp",
        value: 15,
    },
    wdl: null,
};

const CP_CEILING = 1000;

export function formatScore(score: ScoreValue, precision = 2): string {
    let scoreText = match(score.type)
        .with("cp", () => Math.abs(score.value / 100).toFixed(precision))
        .with("mate", () => `M${Math.abs(score.value)}`)
        .with("dtz", () => `DTZ${Math.abs(score.value)}`)
        .exhaustive();
    if (score.type !== "dtz") {
        if (score.value > 0) {
            scoreText = `+${scoreText}`;
        }
        if (score.value < 0) {
            scoreText = `-${scoreText}`;
        }
    }
    return scoreText;
}

export function getTerminalScore(position?: Chess | null): ScoreValue | null {
    const outcome = position?.outcome();
    if (!outcome) return null;
    if (!outcome.winner) return { type: "cp", value: 0 };
    return { type: "mate", value: outcome.winner === "white" ? 1 : -1 };
}

export function getWinChance(centipawns: number) {
    return 100 / (1 + Math.exp(-0.00368208 * centipawns));
}

/** Convert a white-relative score to the mover's expected points on a 0–100 scale. */
export function expectedPoints(score: ScoreValue, color: Color): number | null {
    if (!Number.isFinite(score.value) || score.type === "dtz") return null;
    const value = color === "white" ? score.value : -score.value;
    if (score.type === "mate") return value > 0 ? 100 : value < 0 ? 0 : null;
    return getWinChance(value);
}

/** DTZ is a distance, so only use its sign for the position display. */
export function positionPoints(score: ScoreValue, color: Color): number | null {
    if (score.type !== "dtz") return expectedPoints(score, color);
    if (!Number.isFinite(score.value)) return null;
    return 50 + 50 * Math.sign(color === "white" ? score.value : -score.value);
}

export function compareScores(bestScore: ScoreValue, playedScore: ScoreValue, color: Color) {
    const best = expectedPoints(bestScore, color);
    const played = expectedPoints(playedScore, color);
    // Separate searches occasionally disagree. A large gain over the supposed
    // best move gives us no reliable baseline for grading or accuracy.
    if (best === null || played === null || played > best + 3) return null;
    return { best, played, loss: Math.max(0, best - played) };
}

// Mate zero has no sign. Resolve its winner from the actual position, without
// changing the stored score (which must still round-trip as [%eval #0]). The
// signed sentinel is only for consumers that normalize mate scores by sign.
export function resolveMateScore(score: ScoreValue, fen: string): ScoreValue {
    if (score.type !== "mate" || score.value !== 0) return score;
    const [position] = positionFromFen(fen);
    if (!position?.isCheckmate()) return score;
    return { type: "mate", value: position.turn === "white" ? -1 : 1 };
}

export function normalizeScore(score: ScoreValue, color: Color): number {
    let cp = score.value;
    if (color === "black") {
        cp *= -1;
    }
    if (score.type === "mate") {
        cp = CP_CEILING * Math.sign(cp);
    }
    return minMax(cp, -CP_CEILING, CP_CEILING);
}

function normalizeScores(
    prev: ScoreValue,
    next: ScoreValue,
    color: Color,
): { prevCP: number; nextCP: number } {
    return {
        prevCP: normalizeScore(prev, color),
        nextCP: normalizeScore(next, color),
    };
}

export function getAccuracy(prev: ScoreValue, next: ScoreValue, color: Color): number | null {
    const comparison = compareScores(prev, next, color);
    if (!comparison) return null;
    return minMax(103.1668 * Math.exp(-0.04354 * comparison.loss) - 3.1669 + 1, 0, 100);
}

export function getCPLoss(prev: ScoreValue, next: ScoreValue, color: Color): number {
    const { prevCP, nextCP } = normalizeScores(prev, next, color);

    return Math.max(0, prevCP - nextCP);
}

export function getAnnotation(
    prevprev: ScoreValue | null,
    prev: ScoreValue | null,
    next: ScoreValue,
    color: Color,
    prevMoves: BestMoves[],
    is_sacrifice?: boolean,
    move?: string,
): Annotation {
    const { prevCP, nextCP } = normalizeScores(prev || { type: "cp", value: 0 }, next, color);
    const winChanceDiff = getWinChance(prevCP) - getWinChance(nextCP);

    if (winChanceDiff > 20) return "??";
    if (winChanceDiff > 10) return "?";
    if (winChanceDiff > 5) return "?!";

    if (prevMoves.length > 1) {
        const scores = normalizeScores(prevMoves[0].score.value, prevMoves[1].score.value, color);
        if (
            getWinChance(scores.prevCP) - getWinChance(scores.nextCP) > 10 &&
            move === prevMoves[0].sanMoves[0]
        ) {
            const scores = normalizeScores(
                prevprev || { type: "cp", value: 0 },
                prevMoves[0].score.value,
                color,
            );
            if (is_sacrifice) return "!!";
            if (getWinChance(scores.nextCP) - getWinChance(scores.prevCP) > 5) return "!";
        } else if (is_sacrifice && nextCP > -200) {
            return "!?";
        }
    }
    return "";
}
