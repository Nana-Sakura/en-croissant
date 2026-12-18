import pgn from "./fixtures/terminal-mate-zero.pgn?raw";
import { INITIAL_FEN } from "chessops/fen";
import { getChartEvaluation } from "@/components/common/evalChartScore";
import { resolveMateScore } from "../score";
import { importMainline } from "./importMainline";
import { expect, test } from "vitest";
import { getGameStats, getPGN, innerParsePGN } from "../chess";
import { positionFromFen } from "../chessops";
import { treeIteratorMainLine } from "../treeReducer";

test("the reported game credits checkmate without rewriting its saved evaluations", () => {
    const { root } = importMainline(pgn);
    const nodes = [...treeIteratorMainLine(root)].map(({ node }) => node);
    const last = nodes.at(-1)!;
    expect(nodes).toHaveLength(100);
    expect(last.san).toBe("Re4#");
    expect(positionFromFen(last.fen)[0]?.isCheckmate()).toBe(true);
    const before = JSON.stringify(root);
    const stats = getGameStats(root);
    // The local report blends the arithmetic and smoothed harmonic means.
    // An unsigned mate must give the same result as its signed equivalent.
    const signed = importMainline(pgn.replace("[%eval #0]", "[%eval #1]"));
    expect(getGameStats(signed.root)).toEqual(stats);
    expect(stats.evaluatedMoves).toBe(99);
    expect(stats.whiteAccuracy).toBeCloseTo(91.2798923891, 6);
    expect(stats.blackAccuracy).toBeCloseTo(87.6753821672, 6);
    expect(stats.whiteCPL).toBeCloseTo(31.54, 6);
    expect(stats.blackCPL).toBeCloseTo(50.1224489796, 6);
    expect(JSON.stringify(root)).toBe(before);
    expect(
        getPGN(root, {
            headers: null,
            glyphs: true,
            comments: true,
            variations: true,
            extraMarkups: true,
        }),
    ).toContain("[%eval #0]");
});

test.each([
    ["white", "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1", "Qg7#", 1],
    ["black", "8/8/8/8/8/6k1/5q2/7K b - - 0 1", "Qg2#", -1],
] as const)("mate zero gives %s's mating move full credit", (color, fen, san, sign) => {
    const { root } = innerParsePGN(
        [
            { type: "Comment", value: `[%eval #${sign}]` },
            { type: "San", value: san },
            { type: "Comment", value: "[%eval #0]" },
        ],
        fen,
    );
    expect(positionFromFen(root.children[0].fen)[0]?.isCheckmate()).toBe(true);
    const stats = getGameStats(root);
    expect(color === "white" ? stats.whiteAccuracy : stats.blackAccuracy).toBe(100);
    expect(color === "white" ? stats.whiteCPL : stats.blackCPL).toBe(0);
});

test.each([
    ["7k/6Q1/6K1/8/8/8/8/8 b - - 1 1", 1],
    ["8/8/8/8/8/6k1/6q1/7K w - - 1 2", -1],
] as const)("the graph ends on the winning side for %s", (fen, winner) => {
    const score = { value: { type: "mate" as const, value: 0 }, wdl: null };
    expect(getChartEvaluation({ score, fen, children: [] })).toBe(winner);
    expect(getChartEvaluation({ score: null, fen, children: [] })).toBe(winner);
    expect(score.value.value).toBe(0);
});

test("mate zero is resolved only for an actual checkmate", () => {
    const zero = { type: "mate" as const, value: 0 };
    for (const fen of [INITIAL_FEN, "invalid", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"]) {
        expect(resolveMateScore(zero, fen)).toBe(zero);
        expect(
            getChartEvaluation({ score: { value: zero, wdl: null }, fen, children: [] }),
        ).toBeUndefined();
    }
    expect(
        getChartEvaluation({ score: null, fen: "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", children: [] }),
    ).toBe(0);
});

test("ordinary scores and nonzero mate distances are unchanged", () => {
    for (const score of [
        { type: "cp", value: 0 },
        { type: "cp", value: 180 },
        { type: "mate", value: 3 },
        { type: "mate", value: -4 },
    ] as const) {
        expect(resolveMateScore(score, INITIAL_FEN)).toBe(score);
    }
    expect(
        getChartEvaluation({
            score: { value: { type: "cp", value: 0 }, wdl: null },
            fen: INITIAL_FEN,
            children: [],
        }),
    ).toBe(0);
});

test("the graph uses the same centipawn curve and tablebase direction as the board", () => {
    const position = { fen: INITIAL_FEN, children: [] };
    const chart = (type: "cp" | "dtz", value: number) =>
        getChartEvaluation({ ...position, score: { value: { type, value }, wdl: null } });
    expect(chart("cp", 100)).toBeCloseTo(Math.tanh(0.00368208 * 50), 8);
    expect(chart("dtz", 1)).toBe(1);
    expect(chart("dtz", -3)).toBe(-1);
    expect(chart("dtz", 0)).toBe(0);
});

test("coverage counts isolated scores without grading across missing or unresolved positions", () => {
    const { root } = importMainline(
        "1. e4 {[%eval 0.15]} e5 {[%eval #0]} 2. Nf3 {[%eval -1.20]} Nc6 {[%eval -1.20]} *",
    );
    const stats = getGameStats(root);
    expect(stats.totalMoves).toBe(4);
    expect(stats.evaluatedMoves).toBe(3);
    expect(stats.phaseAccuracy.opening.white).toEqual({ accuracy: 100, moves: 1 });
    expect(stats.phaseAccuracy.opening.black).toEqual({ accuracy: 100, moves: 1 });
    expect(stats.whiteCPL).toBe(0);
    expect(stats.blackCPL).toBe(0);
});
