import type { Chess, Square } from "chessops";

export type TrainingTimingGroup = "longThink" | "quick" | "pressure" | "ordinary" | "untimed";

export interface TimingWindow {
    quick: number | null;
    long: number;
    pressure: number;
}

interface TimedMove {
    elapsed: number;
    clockBefore?: number;
    window?: TimingWindow;
}

// A reserve for five average moves, capped at 30s and discounted for the
// fraction of the budget replenished by increment. Keep it stable within a game
// so changing board complexity cannot create a run of apparent clock pressure.
export function pressureLimit(initial: number, increment: number) {
    const total = initial + 40 * increment;
    return total > 0 ? Math.round((10 * Math.min(30, initial / 8) * initial) / total) / 10 : 0;
}

// Use the same 40-move convention as the time-control classifier. The square
// root softens clock differences across formats. These are review heuristics,
// not a recommendation for how many seconds to spend on a move.
function clockBudget(initial: number, increment: number, clock?: number) {
    const reserve = Math.max(Math.min(30, initial / 4), initial / 5, increment * 2);
    const seconds = Math.max(clock ?? initial, reserve) / 40 + increment;
    return { seconds, ample: clock !== undefined && clock >= reserve && clock > 0 };
}

function windowFor(
    seconds: number,
    ample: boolean,
    pressure: number,
    adjustment = 1,
): TimingWindow {
    const reference = Math.sqrt(10 * seconds) * adjustment;
    // Short blitz clocks produce a tiny square-root threshold. Keep 5–10s
    // decisions out of the ordinary sample in 2+1, while scaling down for bullet.
    const quickFloor = Math.min(10, seconds * 3) * Math.max(1, adjustment);
    return {
        quick: ample ? Math.round(Math.max(reference, quickFloor) * 10) / 10 : null,
        long: Math.round(reference * 20) / 10,
        pressure,
    };
}

// Only inspect legal options on the board BEFORE the decision. In particular,
// a later blunder or a missed reply cannot turn a normal move into a quick one.
function choiceFactor(before: Chess, lastCapture?: Square) {
    let choices = 0;
    let recaptures = 0;
    const targets = new Set<Square>();
    const opponent = before.board[before.turn === "white" ? "black" : "white"];
    for (const [from, dests] of before.allDests()) {
        choices += dests.size();
        if (lastCapture !== undefined && dests.has(lastCapture)) recaptures++;
        for (const to of dests.intersect(opponent)) targets.add(to);
        if (
            before.board.pawn.has(from) &&
            before.epSquare !== undefined &&
            dests.has(before.epSquare)
        )
            targets.add(before.epSquare);
    }
    if (recaptures > 1) return 1.25;
    if (choices <= 3 || (recaptures === 1 && targets.size === 1)) return 0.75;
    return targets.size >= 2 ? 1.25 : 1;
}

/** One rolling, clock-normalized baseline per game, using only earlier decisions. */
export function createTimingWindow(initial: number, increment: number) {
    const recent: number[] = [];
    const pressure = pressureLimit(initial, increment);
    return (timing: TimedMove, before: Chess, lastCapture?: Square): TimingWindow => {
        const { seconds, ample } = clockBudget(initial, increment, timing.clockBefore);
        const factor = choiceFactor(before, lastCapture);
        let pace = 1;
        if (recent.length >= 5) {
            const sorted = [...recent].sort((a, b) => a - b);
            const middle = Math.floor(sorted.length / 2);
            const median = (sorted[middle] + sorted[sorted.length - 1 - middle]) / 2;
            // Let personal pace move the thresholds by at most 12.5% either way.
            pace = 0.75 + 0.25 * Math.max(0.5, Math.min(1.5, median));
        }
        const window = windowFor(seconds, ample, pressure, factor * pace);
        // Ignore opening preparation, time scrambles and routine recaptures.
        if (ample && before.fullmoves > 4 && factor >= 1) {
            recent.push(timing.elapsed / (seconds * factor));
            if (recent.length > 9) recent.shift();
        }
        return window;
    };
}

export function trainingTimingGroup(
    timing: TimedMove | undefined,
    initial: number,
): TrainingTimingGroup {
    if (!timing) return "untimed";
    let window = timing.window;
    if (!window) {
        const { seconds, ample } = clockBudget(initial, 0, timing.clockBefore);
        window = windowFor(seconds, ample, pressureLimit(initial, 0));
    }
    const { quick, long, pressure } = window;
    if (timing.clockBefore !== undefined && timing.clockBefore <= pressure) return "pressure";
    if (quick !== null && timing.elapsed <= quick) return "quick";
    if (timing.elapsed >= long && timing.elapsed > 0) return "longThink";
    return "ordinary";
}
