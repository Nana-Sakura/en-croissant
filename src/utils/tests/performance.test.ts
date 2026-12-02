import { expect, test } from "vitest";
import type { ScoreValue } from "@/bindings";
import type { MoveEvaluation } from "../classification";
import { estimatePerformanceRating } from "../performance";

const cp = (value: number): ScoreValue => ({ type: "cp", value });
const decision = (best: number, played: number): MoveEvaluation => ({
    best: cp(best),
    played: cp(played),
});
const repeat = (move: MoveEvaluation, count: number) => Array<MoveEvaluation>(count).fill(move);
const estimate = (moves: MoveEvaluation[], ownElo: number | null = null) =>
    estimatePerformanceRating({ moves, color: "white", ownElo });

test("requires enough informative decisions even when a rating is present", () => {
    const easyMoves = repeat(decision(800, 800), 20);
    expect(estimate([...repeat(decision(0, 0), 7), ...easyMoves])).toBe(0);
    expect(estimate(repeat(decision(0, 0), 8))).toBeGreaterThan(1600);
    expect(estimate(easyMoves)).toBe(0);
    expect(estimate(repeat(decision(-800, -800), 20))).toBe(0);
    expect(estimate(repeat(decision(0, 0), 7), 2800)).toBe(0);
});

test("a PGN rating only nudges the move-based estimate and can be absent", () => {
    const moves = repeat(decision(0, -55), 24);
    const baseline = estimate(moves);
    expect(baseline).toBeGreaterThan(0);
    expect(estimate(moves, 0)).toBe(baseline);
    expect(estimate(moves, Infinity)).toBe(baseline);
    expect(estimate(moves, 1036)).toBeLessThan(baseline);
    expect(estimate(moves, 2000)).toBeGreaterThan(baseline);
    expect(estimate(moves, 1036)).toBeGreaterThanOrEqual(baseline - 100);
    expect(estimate(moves, 3500)).toBeLessThanOrEqual(baseline + 100);

    const short = moves.slice(0, 8);
    expect(estimate(short) - estimate(short, 1036)).toBeGreaterThan(
        baseline - estimate(moves, 1036),
    );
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
    const contested = repeat(decision(0, -55), 24);
    const routine = repeat(decision(900, 900), 30);
    const thrownWins = repeat(decision(900, -70), 4);
    expect(Math.abs(estimate([...contested, ...routine]) - estimate(contested))).toBeLessThanOrEqual(25);
    expect(estimate([...contested, ...thrownWins])).toBeLessThan(estimate(contested));
});

test("a loss of forced mate still matters but retaining the mate adds no evidence", () => {
    const mate: ScoreValue = { type: "mate", value: 4 };
    const clean = repeat(decision(0, -55), 24);
    const matePreserved = repeat({ best: mate, played: { type: "mate", value: 7 } }, 20);
    const mateLost = repeat({ best: mate, played: cp(0) }, 4);
    expect(estimate([...clean, ...matePreserved])).toBe(estimate(clean));
    expect(estimate([...clean, ...mateLost])).toBeLessThan(estimate(clean));
});

test("the estimate is symmetric for both sides and ignores incomparable evaluations", () => {
    const whiteMoves = repeat(decision(25, -80), 24);
    const blackMoves = repeat(decision(-25, 80), 24);
    const unusable = [
        decision(0, 500),
        decision(Infinity, 0),
        { best: { type: "dtz", value: 9 } as const, played: cp(0) },
    ];
    expect(estimate([...whiteMoves, ...unusable])).toBe(estimate(whiteMoves));
    expect(estimatePerformanceRating({ moves: blackMoves, color: "black" })).toBe(
        estimate(whiteMoves),
    );
});
