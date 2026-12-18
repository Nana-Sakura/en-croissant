import { type Chess, type Color, isNormal, parseUci, type Square } from "chessops";
import { makeSan } from "chessops/san";
import type { ReportEvaluation } from "./classification";
import models from "./performanceModel.json";
import { GAME_PHASES, type GamePhase } from "./phase";
import { compareScores, expectedPoints } from "./score";
import { parseClockTimeControl } from "./timeControl";

export type PerformanceMove = ReportEvaluation & {
    before?: Chess | null;
    previousCapture?: Square;
    /** Seconds left on the mover's clock after playing this move. */
    clock?: number | null;
    /** Phase of the game this decision belongs to. */
    phase?: GamePhase;
};

const RATING_FLOOR = 1200;
const MIN_EFFECTIVE_MOVES = 8;
// Mistakes made with less than this many seconds left are progressively
// weaker evidence of the player's true strength.
const PRESSURE_SECONDS = 30;

// The calibration games range from 3+2 to 15+10. Keep other speeds within
// that range, and use its log midpoint when a clock is missing or unreadable.
export function performanceTempo(timeControl?: string | null) {
    const clock = parseClockTimeControl(timeControl ?? "");
    if (!clock) return 0.5;
    const seconds = clock.initial + clock.increment * 40;
    return Math.max(0, Math.min(1, Math.log(seconds / 260) / Math.log(5)));
}

function legalMoveCount(before: Chess) {
    let count = 0;
    for (const [from, targets] of before.allDests()) {
        count += targets.size();
        if (before.board.pawn.has(from)) {
            for (const to of targets) if (to < 8 || to >= 56) count += 3;
        }
    }
    return count;
}

/** Evidence weight for a decision given the mover's remaining clock. */
export function performancePressureWeight(clock?: number | null) {
    if (clock == null || !Number.isFinite(clock)) return 1;
    return Math.min(1, Math.max(0.05, clock / (clock + PRESSURE_SECONDS)));
}

/**
 * Shared by the offline fit and report inference. Move scores are white-relative;
 * expected points and costs are measured from the mover's side.
 */
export function performanceObservation(move: PerformanceMove, color: Color) {
    const scores = compareScores(move.best, move.played, color);
    if (!scores) return null;
    const { best, played, loss } = scores;
    const legal = move.before ? legalMoveCount(move.before) : 25;
    if (legal < 2) return null;

    // Only the position BEFORE the decision supplies evidence of strength.
    // A thrown win can still incur the full cost, even from a forced mate.
    const weight = (1 - Math.abs(best - 50) / 50) ** 2 * performancePressureWeight(move.clock);
    const distance =
        best >= 50 && played <= 50 ? 0 : Math.min(Math.abs(best - 50), Math.abs(played - 50));
    const cost = (1 - distance / 50) ** 2 * (loss / (loss + 10));
    const candidate = move.bestUci ? parseUci(move.bestUci) : undefined;
    const capture =
        candidate && isNormal(candidate) && move.before?.isLegal(candidate)
            ? makeSan(move.before, candidate).includes("x")
            : false;
    const recapture = capture && move.previousCapture === candidate?.to;
    const second = move.runnerUp && expectedPoints(move.runnerUp, color);
    const gap =
        second == null || second > best
            ? null
            : Math.min(2, Math.log1p(best - second) / Math.log(11));
    return {
        weight,
        cost,
        capture: Number(capture),
        recapture: Number(recapture),
        choices: (Math.min(55, legal) - 25) / 20,
        gap,
    };
}

type Observation = NonNullable<ReturnType<typeof performanceObservation>>;
type Decision = { weight: number; offset: number; slope: number };

function decisionOffset(o: Observation, tempo: number, calibration: typeof models) {
    const model = o.gap === null ? calibration.single : calibration.multi;
    let offset =
        model.intercept +
        model.recapture * o.recapture +
        model.capture * o.capture +
        model.choices * o.choices +
        model.tempo * tempo;
    if (o.gap !== null) {
        const multi = calibration.multi;
        offset += o.gap * (multi.gap + multi.captureGap * o.capture + multi.gapSquared * o.gap);
    }
    return { offset, slope: model.rating };
}

function solvePerformance(decisions: readonly Decision[], observed: number) {
    let evidence = 0;
    for (const decision of decisions) evidence += decision.weight;
    if (evidence < MIN_EFFECTIVE_MOVES) return null;

    // A common regularizer keeps perfect short sequences finite. Both fitted
    // rating slopes are negative, so the residual is strictly decreasing.
    function residual(rating: number) {
        let total = -observed - 2 * ((rating - 2100) / 1000);
        for (const { weight, offset, slope } of decisions) {
            total += weight / (1 + Math.exp(-(offset + slope * ((rating - 2000) / 1000))));
        }
        return total;
    }
    let low = 0;
    let high = 3200;
    for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (residual(mid) >= 0) low = mid;
        else high = mid;
    }
    return low;
}

/** Find the strength whose expected cost matches this game's observed cost. */
export function inferPerformance(
    observations: readonly Observation[],
    tempo: number,
    calibration = models,
) {
    let observed = 0;
    const decisions = observations.map((o) => {
        observed += o.weight * o.cost;
        return { weight: o.weight, ...decisionOffset(o, tempo, calibration) };
    });
    return solvePerformance(decisions, observed);
}

export type PerformanceGame = {
    moves: readonly PerformanceMove[];
    color: Color;
    timeControl?: string | null;
};

/**
 * Aggregate the decisions from several recent games of the same player into
 * one estimate. Each game keeps its own color and time control.
 */
export function inferPlayerPerformance(games: readonly PerformanceGame[], calibration = models) {
    const decisions: Decision[] = [];
    let observed = 0;
    for (const game of games) {
        const result = collectDecisions(game, calibration);
        decisions.push(...result.decisions);
        observed += result.observed;
    }
    return solvePerformance(decisions, observed);
}

type RatedDecision = Decision & { cost: number; phase?: GamePhase };

function collectDecisions(game: PerformanceGame, calibration: typeof models) {
    const tempo = performanceTempo(game.timeControl);
    const decisions: RatedDecision[] = [];
    let observed = 0;
    for (const move of game.moves) {
        const o = performanceObservation(move, game.color);
        if (!o) continue;
        observed += o.weight * o.cost;
        decisions.push({
            weight: o.weight,
            cost: o.cost,
            phase: move.phase,
            ...decisionOffset(o, tempo, calibration),
        });
    }
    return { decisions, observed };
}

function seededRandom(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function quantile(sorted: readonly number[], p: number) {
    return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

export type PerformancePhaseEstimate = {
    /** Zero hides the phase estimate. */
    rating: number;
    decisions: number;
    evidence: number;
};

export type PerformanceProfile = {
    /** Overall displayed rating; zero means there was not enough evidence. */
    rating: number;
    /** 90% interval from resampling whole games, rounded to 25. */
    interval: [number, number] | null;
    games: number;
    decisions: number;
    evidence: number;
    phases: Record<GamePhase, PerformancePhaseEstimate>;
};

/**
 * Estimate a player from several games, including a bootstrap interval over
 * games and separate opening/middlegame/endgame estimates.
 */
export function inferPerformanceProfile(
    games: readonly PerformanceGame[],
    calibration = models,
): PerformanceProfile {
    const perGame = games.map((game) => collectDecisions(game, calibration));
    const all: RatedDecision[] = [];
    let observed = 0;
    for (const result of perGame) {
        all.push(...result.decisions);
        observed += result.observed;
    }
    const evidence = all.reduce((sum, d) => sum + d.weight, 0);

    const phases = {} as Record<GamePhase, PerformancePhaseEstimate>;
    for (const phase of GAME_PHASES) {
        const subset = all.filter((d) => d.phase === phase);
        const phaseObserved = subset.reduce((sum, d) => sum + d.weight * d.cost, 0);
        phases[phase] = {
            rating: displayPerformanceRating(solvePerformance(subset, phaseObserved)),
            decisions: subset.length,
            evidence: subset.reduce((sum, d) => sum + d.weight, 0),
        };
    }

    let interval: [number, number] | null = null;
    if (perGame.length >= 2) {
        const random = seededRandom(0x9e3779b9);
        const samples: number[] = [];
        for (let b = 0; b < 80; b++) {
            const decisions: RatedDecision[] = [];
            let sampleObserved = 0;
            for (let i = 0; i < perGame.length; i++) {
                const picked = perGame[Math.floor(random() * perGame.length)];
                decisions.push(...picked.decisions);
                sampleObserved += picked.observed;
            }
            const value = solvePerformance(decisions, sampleObserved);
            if (value !== null) samples.push(value);
        }
        if (samples.length >= 8) {
            samples.sort((a, b) => a - b);
            interval = [
                Math.round(quantile(samples, 0.05) / 25) * 25,
                Math.round(quantile(samples, 0.95) / 25) * 25,
            ];
        }
    }

    return {
        rating: displayOverallPerformance(solvePerformance(all, observed)),
        interval,
        games: perGame.length,
        decisions: all.length,
        evidence,
        phases,
    };
}

/** Zero hides the estimate in the report. Check the floor before rounding. */
export function displayPerformanceRating(raw: number | null) {
    return raw !== null && Number.isFinite(raw) && raw >= RATING_FLOOR
        ? Math.round(raw / 25) * 25
        : 0;
}

/**
 * The pooled overall estimate uses every decision, so it is shown even below
 * the phase floor. Only missing evidence (or a near-zero extrapolated rating)
 * hides it.
 */
function displayOverallPerformance(raw: number | null) {
    return raw !== null && Number.isFinite(raw) ? Math.round(raw / 25) * 25 : 0;
}

export function estimatePerformanceRating({
    moves,
    color,
    timeControl,
}: {
    moves: readonly PerformanceMove[];
    color: Color;
    timeControl?: string | null;
}): number {
    const decisions = moves
        .map((move) => performanceObservation(move, color))
        .filter((d) => d !== null);
    const raw = inferPerformance(decisions, performanceTempo(timeControl));
    return displayPerformanceRating(raw);
}

export function estimatePlayerPerformanceRating(games: readonly PerformanceGame[]): number {
    return displayPerformanceRating(inferPlayerPerformance(games));
}
