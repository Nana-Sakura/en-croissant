import { Chess, parseSquare } from "chessops";
import { parseSan } from "chessops/san";
import { expect, test } from "vitest";
import type { ScoreValue } from "@/bindings";
import type { MoveEvaluation } from "../classification";
import { positionFromFen } from "../chessops";
import {
    displayPerformanceRating,
    estimatePerformanceRating,
    estimatePlayerPerformanceRating,
    inferPerformance,
    inferPerformanceProfile,
    performanceObservation,
    performanceTempo,
    type PerformanceMove,
} from "../performance";

const cp = (value: number): ScoreValue => ({ type: "cp", value });
const decision = (best: number, played: number): MoveEvaluation => ({
    best: cp(best),
    played: cp(played),
});
const repeat = (move: PerformanceMove, count: number) => Array<PerformanceMove>(count).fill(move);
const estimate = (moves: PerformanceMove[], timeControl?: string) =>
    estimatePerformanceRating({ moves, color: "white", timeControl });
// Unrounded estimate, for assertions about direction rather than 25-point display steps.
const rawEstimate = (moves: PerformanceMove[]): number => {
    const observations = moves
        .map((move) => performanceObservation(move, "white"))
        .filter((decision): decision is NonNullable<typeof decision> => decision !== null);
    const rating = inferPerformance(observations, 0.5);
    if (rating === null) throw new Error("insufficient evidence");
    return rating;
};

test("requires enough contested positions before the move", () => {
    const easyMoves = repeat(decision(800, 800), 20);
    expect(estimate([...repeat(decision(0, 0), 7), ...easyMoves])).toBe(0);
    expect(estimate(repeat(decision(0, 0), 8))).toBeGreaterThan(1600);
    expect(estimate(easyMoves)).toBe(0);
    expect(estimate(repeat(decision(-800, -800), 20))).toBe(0);
    expect(estimate([...repeat(decision(0, 0), 7), ...repeat(decision(900, -120), 4)])).toBe(0);
});

test("hides estimates below the floor before rounding", () => {
    for (const missing of [null, Infinity, NaN, 0, 1199.99]) {
        expect(displayPerformanceRating(missing)).toBe(0);
    }
    expect(displayPerformanceRating(1200)).toBe(1200);
    expect(displayPerformanceRating(1214)).toBe(1225);
    expect(estimate(repeat(decision(0, -150), 24))).toBe(0);
});

test("uses the game clock within the calibration range and handles missing time controls", () => {
    expect(performanceTempo("120+1")).toBe(performanceTempo("180+2"));
    expect(performanceTempo("5400+30")).toBe(performanceTempo("900+10"));
    expect(performanceTempo("-")).toBe(0.5);
    expect(performanceTempo(null)).toBe(0.5);
    const moves = repeat(decision(0, -15), 24);
    expect(estimate(moves, "180+2")).toBeGreaterThan(estimate(moves, "900+10"));
});

test("uses the engine candidate, not the played move, to recognize a recapture", () => {
    const before = Chess.default();
    for (const san of ["e4", "d5", "exd5"]) before.play(parseSan(before, san)!);
    const capture = { ...decision(0, 0), before, bestUci: "d8d5", runnerUp: cp(100) };
    const recapture = { ...capture, previousCapture: parseSquare("d5") };
    expect(performanceObservation(recapture, "black")).toMatchObject({ capture: 1, recapture: 1 });
    expect(performanceObservation(capture, "black")).toMatchObject({ capture: 1, recapture: 0 });
    const score = (m: PerformanceMove) =>
        estimatePerformanceRating({ moves: repeat(m, 16), color: "black" });
    expect(score(recapture)).toBeLessThan(score(capture));
    expect(performanceObservation({ ...capture, runnerUp: undefined }, "black")?.gap).toBeNull();
    expect(performanceObservation({ ...capture, runnerUp: cp(-100) }, "black")?.gap).toBeNull();
    expect(performanceObservation({ ...capture, runnerUp: cp(0) }, "black")?.gap).toBe(0);
});

test("counts promotions separately and excludes forced moves", () => {
    const observation = (fen: string) =>
        performanceObservation(
            {
                ...decision(0, 0),
                before: positionFromFen(fen)[0],
            },
            "white",
        );
    expect(observation("k5r1/8/8/8/8/8/8/7K w - - 0 1")).toBeNull();
    expect(observation("4k3/P5r1/8/8/8/8/5r2/7K w - - 0 1")?.choices).toBe((4 - 25) / 20);
});

test("a larger loss on the same decisions cannot improve the estimate", () => {
    const normal = repeat(decision(0, -15), 18);
    for (const best of [0, 150, 500, 1000]) {
        const estimates = [0, 10, 40, 100, 300, 600, 1300].map((delta) =>
            rawEstimate([...normal, ...repeat(decision(best, best - delta), 4)]),
        );
        expect(estimates).toEqual([...estimates].sort((a, b) => b - a));
        expect(estimates[0]).toBeGreaterThan(estimates.at(-1)!);
    }
});

test("clean play in contested positions earns a larger adjustment with more evidence", () => {
    const clean = decision(0, 0);
    const short = estimate(repeat(clean, 8));
    const long = estimate(repeat(clean, 24));
    expect(short).toBeGreaterThan(1600);
    expect(long).toBeGreaterThan(short);
    expect(long % 25).toBe(0);
    expect(estimate(repeat(decision(0, -150), 24))).toBeLessThan(1600);
});

test("routine conversion does not inflate the estimate, but throwing away wins costs Elo", () => {
    const contested = repeat(decision(0, -15), 24);
    const routine = repeat(decision(900, 900), 30);
    const thrownWins = repeat(decision(900, -70), 4);
    expect(
        Math.abs(estimate([...contested, ...routine]) - estimate(contested)),
    ).toBeLessThanOrEqual(25);
    expect(rawEstimate([...contested, ...thrownWins])).toBeLessThan(rawEstimate(contested));
});

test("forced mate positions carry no rating evidence in either direction", () => {
    const mate: ScoreValue = { type: "mate", value: 4 };
    const clean = repeat(decision(0, -15), 24);
    const matePreserved = repeat({ best: mate, played: { type: "mate", value: 7 } }, 20);
    const mateLost = repeat({ best: mate, played: cp(0) }, 4);
    expect(estimate([...clean, ...matePreserved])).toBe(estimate(clean));
    expect(rawEstimate([...clean, ...mateLost])).toBeCloseTo(rawEstimate(clean));
});

test("the estimate is symmetric for both sides and ignores incomparable evaluations", () => {
    const whiteMoves = repeat(decision(25, 10), 24);
    const blackMoves = repeat(decision(-25, -10), 24);
    const unusable = [
        decision(0, 500),
        decision(Infinity, 0),
        { best: { type: "dtz", value: 9 } as const, played: cp(0) },
    ];
    expect(estimate(whiteMoves)).toBeGreaterThan(1400);
    expect(estimate([...whiteMoves, ...unusable])).toBe(estimate(whiteMoves));
    expect(estimatePerformanceRating({ moves: blackMoves, color: "black" })).toBe(
        estimate(whiteMoves),
    );
});

test("mistakes on a low clock count as weaker evidence", () => {
    const clean = repeat(decision(0, -15), 24);
    const blunder = decision(0, -150);
    const pressured = [...clean, ...repeat({ ...blunder, clock: 5 }, 6)];
    const unhurried = [...clean, ...repeat({ ...blunder, clock: 120 }, 6)];
    expect(rawEstimate(pressured)).toBeGreaterThan(rawEstimate(unhurried));
    expect(performanceObservation({ ...blunder, clock: 5 }, "white")!.weight).toBeLessThan(
        performanceObservation({ ...blunder, clock: 120 }, "white")!.weight,
    );
    // No clock is no information: full evidence weight.
    expect(performanceObservation(blunder, "white")!.weight).toBeCloseTo(1);
});

test("aggregates several games of the same player into one estimate", () => {
    const a = repeat(decision(0, -15), 12);
    const b = repeat(decision(25, 10), 12);
    expect(
        estimatePlayerPerformanceRating([
            { moves: a, color: "white", timeControl: "180+2" },
            { moves: b, color: "white", timeControl: "180+2" },
        ]),
    ).toBe(estimate([...a, ...b], "180+2"));
    // Below the FIDE floor stays hidden.
    expect(
        estimatePlayerPerformanceRating([
            { moves: repeat(decision(0, -150), 12), color: "white", timeControl: "180+2" },
        ]),
    ).toBe(0);
    // A game without an unreadable clock still contributes its moves.
    expect(
        estimatePlayerPerformanceRating([
            { moves: a, color: "white", timeControl: "180+2" },
            { moves: b, color: "white", timeControl: null },
        ]),
    ).toBeGreaterThan(0);
});

test("keeps the pooled overall estimate below the phase floor", () => {
    const profile = inferPerformanceProfile([
        {
            moves: repeat({ ...decision(0, -50), phase: "middlegame" as const }, 24),
            color: "white",
            timeControl: "180+2",
        },
    ]);
    expect(profile.rating).toBeGreaterThan(0);
    expect(profile.rating).toBeLessThan(1200);
    // Phase estimates still respect their own floor.
    expect(profile.phases.middlegame.rating).toBe(0);
});

test("profile splits phases and resamples whole games", () => {
    const opening = repeat({ ...decision(0, -15), phase: "opening" as const }, 12);
    const middlegame = repeat({ ...decision(0, -30), phase: "middlegame" as const }, 12);
    const endgame = repeat({ ...decision(0, -5), phase: "endgame" as const }, 12);
    const single = inferPerformanceProfile([
        { moves: [...opening, ...middlegame, ...endgame], color: "white", timeControl: "180+2" },
    ]);
    expect(single.rating).toBe(estimate([...opening, ...middlegame, ...endgame], "180+2"));
    expect(single.interval).toBeNull();
    expect(single.decisions).toBe(36);
    expect(single.phases.opening.decisions).toBe(12);
    expect(single.phases.opening.rating).toBeGreaterThan(1200);
    expect(single.phases.middlegame.rating).toBeLessThan(single.phases.opening.rating);

    const games = [
        { moves: repeat(decision(0, -15), 16), color: "white" as const, timeControl: "180+2" },
        { moves: repeat(decision(0, -40), 16), color: "white" as const, timeControl: "180+2" },
        { moves: repeat(decision(0, -10), 16), color: "white" as const, timeControl: "180+2" },
    ];
    const profile = inferPerformanceProfile(games);
    expect(profile.games).toBe(3);
    expect(profile.interval).not.toBeNull();
    const [lo, hi] = profile.interval!;
    expect(lo).toBeLessThanOrEqual(hi);
    expect(lo % 25).toBe(0);
    expect(hi % 25).toBe(0);
    expect(profile).toEqual(inferPerformanceProfile(games));
});
