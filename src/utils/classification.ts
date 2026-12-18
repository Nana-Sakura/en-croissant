import type { MantineColor } from "@mantine/core";
import {
    type Chess,
    type Color,
    isNormal,
    type Move,
    type NormalMove,
    opposite,
    parseUci,
    type Role,
    type Square,
} from "chessops";
import { attacks } from "chessops/attacks";
import { SquareSet } from "chessops/squareSet";

import type { BestMoves, ScoreValue } from "@/bindings";
import type { Annotation } from "./annotation";
import { compareScores, expectedPoints, getTerminalScore } from "./score";

const BACKRANK_WHITE = SquareSet.fromRank(7);
const BACKRANK_BLACK = SquareSet.fromRank(0);

/**
 * Move quality categories, modelled after the review of chess.com.
 *
 * The important difference with a plain win% ladder is that a few categories
 * cannot be derived from the evaluation of the played move alone:
 * - `book` comes from the opening book (the resulting position is still theory)
 * - `forced` is the only legal move
 * - `brilliant` needs a sound sacrifice
 * - `great` finds a critical resource or takes a newly available opportunity
 * - `miss` is a winning opportunity (often a mate) that was not taken
 */
export type MoveQuality =
    | "book"
    | "brilliant"
    | "great"
    | "best"
    | "excellent"
    | "good"
    | "inaccuracy"
    | "mistake"
    | "blunder"
    | "miss"
    | "forced"
    | "none";

export interface QualityInfo {
    label: string;
    translationKey: string;
    color: MantineColor;
    annotation: Annotation;
}

export const QUALITY_INFO: Record<MoveQuality, QualityInfo> = {
    book: { label: "Book", translationKey: "Book", color: "#9c6a42", annotation: "" },
    brilliant: { label: "Brilliant", translationKey: "Brilliant", color: "cyan", annotation: "!!" },
    great: { label: "Great", translationKey: "Great", color: "blue", annotation: "!" },
    best: { label: "Best", translationKey: "Best", color: "green", annotation: "" },
    excellent: { label: "Excellent", translationKey: "Excellent", color: "teal", annotation: "" },
    good: { label: "Good", translationKey: "Good", color: "green", annotation: "" },
    inaccuracy: {
        label: "Inaccuracy",
        translationKey: "Inaccuracy",
        color: "yellow",
        annotation: "?!",
    },
    mistake: { label: "Mistake", translationKey: "Mistake", color: "orange", annotation: "?" },
    blunder: { label: "Blunder", translationKey: "Blunder", color: "red", annotation: "??" },
    miss: { label: "Miss", translationKey: "Miss", color: "red", annotation: "⊗" },
    forced: { label: "Forced", translationKey: "Forced", color: "gray", annotation: "" },
    none: { label: "None", translationKey: "None", color: "gray", annotation: "" },
};

export type MoveEvaluation = { best: ScoreValue; played: ScoreValue };

/** Preserve the decision the player faced, even after live analysis has moved on. */
export type ReportEvaluation = MoveEvaluation & { bestUci?: string; runnerUp?: ScoreValue };

export type MoveQualityResult = {
    quality: MoveQuality;
    bestUci?: string;
    bestSan?: string;
    runnerUp?: ScoreValue;
    isBest?: boolean;
    /** Difference from the best move in expected-score percentage points. */
    loss?: number;
    evaluation?: MoveEvaluation;
    depth?: number;
};

export interface ClassifyMoveInput {
    color: Color;
    playedUci: string;
    playedSan?: string | null;
    before?: Chess | null;
    after?: Chess | null;
    previousMove?: Move | null;
    prevLines?: readonly BestMoves[] | null;
    /** White-relative evaluation of the position after the move. */
    nextScore?: ScoreValue | null;
    nextDepth?: number | null;
    isBook?: boolean;
    previousEvaluation?: MoveEvaluation | null;
    rating?: number | null;
}

// The latest score decides whether the move holds equality. The last five
// completed depths with the same leader tell us whether its edge is durable.
// A newly comparable alternative always vetoes the award.
function holdsEquality(best: BestMoves, color: Color, first: number, second: number): boolean {
    if (first < 48 || first - second <= 3 || second >= 47) return false;
    const clearEdge = (a: number, b: number) => b <= 45 && a - b >= 4.5;
    const current = clearEdge(first, second);
    const recent = best.recentScores;
    if (!recent || recent.length !== 4 || best.depth < 16) return current;
    let votes = Number(current);
    for (const [a, b] of recent) {
        const top = expectedPoints(a, color);
        const runnerUp = expectedPoints(b, color);
        if (top === null || runnerUp === null) return current;
        if (clearEdge(top, runnerUp)) votes++;
    }
    return votes >= 3;
}

export function classifyMove(input: ClassifyMoveInput): MoveQualityResult {
    const { before, after, color } = input;
    const lines = input.prevLines ?? [];
    const best = lines.find((line) => line.multipv === 1 && line.uciMoves.length > 0);
    const candidates = lines.filter(
        (line) => line.depth === best?.depth && line.uciMoves.length > 0,
    );
    const played =
        candidates.find((line) => line.uciMoves[0] === input.playedUci) ??
        (input.playedSan
            ? candidates.find((line) => line.sanMoves[0] === input.playedSan)
            : undefined);
    const terminalScore = getTerminalScore(after);
    const checkmate =
        terminalScore?.type === "mate" && expectedPoints(terminalScore, color) === 100;
    const isBest = checkmate || (best !== undefined && played === best);
    const playedScore = terminalScore ?? played?.score.value ?? input.nextScore;
    const depth =
        best && playedScore
            ? terminalScore || played
                ? best.depth
                : Math.min(best.depth, input.nextDepth ?? 0)
            : undefined;
    const forced = before ? hasOnlyOneMove(before) : false;
    const bestScore = forced || isBest ? playedScore : best?.score.value;
    const comparison = bestScore && playedScore && compareScores(bestScore, playedScore, color);
    const alternative =
        best &&
        candidates.find((line) => line.multipv === 2 && line.uciMoves[0] !== best.uciMoves[0]);
    const runnerUp = alternative?.score.value;
    const alternativePoints = runnerUp ? expectedPoints(runnerUp, color) : null;
    const result = {
        bestUci: checkmate ? input.playedUci : best?.uciMoves[0],
        bestSan: checkmate ? (input.playedSan ?? undefined) : best?.sanMoves[0],
        runnerUp: alternativePoints !== null && (!checkmate || played === best) ? runnerUp : undefined,
        isBest,
        depth,
        loss: comparison?.loss,
        evaluation:
            bestScore && playedScore && comparison
                ? { best: bestScore, played: playedScore }
                : undefined,
    };
    if (input.isBook) return { ...result, quality: "book" };
    if (forced) return { ...result, quality: "forced" };
    if (!comparison || !bestScore || !playedScore) return { ...result, quality: "none" };
    if (checkmate && played !== best) return { ...result, quality: "best" };

    const { best: bestPoints, played: playedPoints, loss } = comparison;

    const minGap = 10;
    const previous = input.previousEvaluation;
    const beforeOpportunity = previous ? expectedPoints(previous.best, color) : null;
    const afterOpportunity = previous ? expectedPoints(previous.played, color) : null;
    const offeredOpportunity =
        beforeOpportunity !== null &&
        afterOpportunity !== null &&
        afterOpportunity - beforeOpportunity >= minGap &&
        Math.abs(afterOpportunity - bestPoints) <= minGap;

    if (best && played) {
        const pointsWithoutPlayed = isBest ? alternativePoints : bestPoints;
        // PGN ratings can lower the material requirement for a declined exchange,
        // but never change the value of the position or the cost of a mistake.
        const minMaterial = input.rating && input.rating > 0 && input.rating <= 1400 ? 200 : 300;
        if (
            pointsWithoutPlayed !== null &&
            pointsWithoutPlayed < 95 &&
            best.depth >= 16 &&
            loss < 2 &&
            playedPoints >= 50 &&
            // A sacrifice that only rescues a draw can be a critical defensive move.
            (playedPoints > 52 || pointsWithoutPlayed >= 45) &&
            before &&
            offersMaterial(before, played.uciMoves, minMaterial)
        ) {
            return { ...result, quality: "brilliant" };
        }

        const gap = alternativePoints === null ? 0 : bestPoints - alternativePoints;
        // Close to equality, a smaller gap can still separate holding from conceding an edge.
        const onlyMoveHoldsEquality =
            alternativePoints !== null && holdsEquality(best, color, bestPoints, alternativePoints);
        const onlyGoodMove =
            alternativePoints !== null &&
            gap >= minGap &&
            (alternativePoints < 45 ||
                (bestPoints >= 75 && alternativePoints < 75) ||
                (alternativePoints < 65 && gap >= 1.5 * minGap));
        const seizesOpportunity =
            offeredOpportunity &&
            ((beforeOpportunity <= 40 && playedPoints >= 48) ||
                (beforeOpportunity <= 60 && playedPoints >= 75));
        if (
            isBest &&
            best.depth >= 12 &&
            bestPoints >= 45 &&
            (onlyMoveHoldsEquality || onlyGoodMove || seizesOpportunity) &&
            (!before ||
                !isRoutineRecapture(
                    before,
                    input.playedUci,
                    input.previousMove,
                    onlyMoveHoldsEquality || onlyGoodMove,
                ))
        ) {
            return { ...result, quality: "great" };
        }
    }

    if (
        isBest ||
        (played && playedScore.type === bestScore.type && playedScore.value === bestScore.value)
    ) {
        return { ...result, quality: "best", isBest: true };
    }

    if (loss >= 20) return { ...result, quality: "blunder" };

    const winning = 75;
    const missedOpportunity =
        offeredOpportunity &&
        beforeOpportunity < winning &&
        bestPoints >= winning &&
        playedPoints >= 48 &&
        playedPoints <= 60;
    if (loss >= 10 && missedOpportunity) return { ...result, quality: "miss" };

    if (loss < 2) return { ...result, quality: "excellent" };
    if (loss < 5) return { ...result, quality: "good" };
    if (loss < 10) return { ...result, quality: "inaccuracy" };
    return { ...result, quality: "mistake" };
}

export function annotationForQuality(quality: MoveQuality): Annotation {
    return QUALITY_INFO[quality].annotation;
}

export function isBadQuality(quality: MoveQuality): boolean {
    return (
        quality === "inaccuracy" ||
        quality === "mistake" ||
        quality === "blunder" ||
        quality === "miss"
    );
}

const MATERIAL_VALUE: Record<Role, number> = {
    pawn: 100,
    knight: 300,
    bishop: 300,
    rook: 500,
    queen: 900,
    king: 0,
};

function hasOnlyOneMove(position: Chess): boolean {
    const ctx = position.ctx();
    let count = 0;
    for (const [from, destinations] of position.allDests(ctx)) {
        count += destinations.size();
        if (
            count > 1 ||
            (destinations.nonEmpty() &&
                position.board.pawn.has(from) &&
                destinations.intersects(
                    position.turn === "white" ? BACKRANK_WHITE : BACKRANK_BLACK,
                ))
        ) {
            return false;
        }
    }
    return count === 1;
}

function isRoutineRecapture(
    position: Chess,
    uci: string,
    previous: Move | null | undefined,
    onlyGoodMove: boolean,
): boolean {
    const played = parseUci(uci);
    if (
        !played ||
        !isNormal(played) ||
        !previous ||
        !isNormal(previous) ||
        played.to !== previous.to
    ) {
        return false;
    }
    const mover = position.board.getRole(played.from);
    const target = position.board.getRole(played.to);
    return (
        mover !== undefined &&
        target !== undefined &&
        MATERIAL_VALUE[mover] <= MATERIAL_VALUE[target] &&
        // The same-depth runner-up already establishes whether other moves fail.
        !(onlyGoodMove && capturesOn(position, played.to).some(({ from }) => from !== played.from))
    );
}

function capturesOn(position: Chess, target: Square): readonly NormalMove[] {
    const victim = position.board.get(target);
    if (!victim || victim.color === position.turn || victim.role === "king") return [];
    const promotionRank = position.turn === "white" ? BACKRANK_WHITE : BACKRANK_BLACK;
    const ctx = position.ctx();
    const captures: NormalMove[] = [];
    for (const from of position.board[position.turn]) {
        const piece = position.board.get(from)!;
        if (!attacks(piece, from, position.board.occupied).has(target)) continue;
        const promotion = piece.role === "pawn" && promotionRank.has(target) ? "queen" : undefined;
        const move = { from, to: target, promotion } as const;
        if (position.isLegal(move, ctx)) captures.push(move);
    }
    return captures;
}

function materialBalance(position: Chess, color: Color): number {
    let balance = 0;
    for (const [, piece] of position.board) {
        balance += MATERIAL_VALUE[piece.role] * (piece.color === color ? 1 : -1);
    }
    return balance;
}

// The side to move can decline the exchange or choose any legal recapture.
function exchangeGain(position: Chess, target: Square): number {
    let gain = 0;
    const victim = position.board.getRole(target);
    if (victim === undefined) return gain;
    for (const capture of capturesOn(position, target)) {
        const next = position.clone();
        next.play(capture);
        const promotionGain = capture.promotion
            ? MATERIAL_VALUE[capture.promotion] - MATERIAL_VALUE.pawn
            : 0;
        const captured = MATERIAL_VALUE[victim] + promotionGain;
        gain = Math.max(gain, captured - exchangeGain(next, target));
    }
    return gain;
}

/** Detect newly offered material on the immediate reply, including declined offers. */
export function offersMaterial(
    before: Chess,
    line: readonly string[],
    minMaterial: number,
): boolean {
    const played = line[0] ? parseUci(line[0]) : undefined;
    if (!played || !isNormal(played) || !before.isLegal(played)) return false;

    const color = before.turn;
    const after = before.clone();
    after.play(played);
    const beforeBalance = materialBalance(before, color);
    const gainOnMove = materialBalance(after, color) - beforeBalance;
    const opponentBefore = before.clone();
    opponentBefore.turn = opposite(color);

    const reply = line[1] ? parseUci(line[1]) : undefined;
    const continuation = line[2] ? parseUci(line[2]) : undefined;
    const legalReply = reply && isNormal(reply) && after.isLegal(reply) ? reply : undefined;
    let balanceAfterContinuation: number | undefined;
    if (legalReply && continuation) {
        const recovery = after.clone();
        recovery.play(legalReply);
        if (recovery.isLegal(continuation)) {
            recovery.play(continuation);
            balanceAfterContinuation = materialBalance(recovery, color);
        }
    }

    const capturedRole = before.board.getRole(played.to);
    // A sound exchange sacrifice can qualify at any rating when the principal
    // variation accepts the rook and the next move leaves the material deficit.
    const acceptedExchange =
        before.board.rook.has(played.from) &&
        (capturedRole === "bishop" || capturedRole === "knight") &&
        legalReply?.to === played.to &&
        balanceAfterContinuation !== undefined &&
        balanceAfterContinuation <= beforeBalance - 200;

    for (const target of after.board[color].diff(after.board.pawn).diff(after.board.king)) {
        const role = after.board.getRole(target);
        const isPieceForPawn = role === "bishop" || role === "knight";
        const requiredLoss =
            isPieceForPawn || (acceptedExchange && target === played.to) ? 200 : minMaterial;
        const oldTarget = target === played.to ? played.from : target;
        if (
            (target !== legalReply?.to ||
                balanceAfterContinuation === undefined ||
                balanceAfterContinuation <= beforeBalance - requiredLoss) &&
            exchangeGain(after, target) - gainOnMove >= requiredLoss &&
            exchangeGain(opponentBefore, oldTarget) < requiredLoss
        ) {
            return true;
        }
    }
    return false;
}
