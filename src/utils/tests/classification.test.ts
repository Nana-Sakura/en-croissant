import type { BestMoves } from "@/bindings";
import { Chess, parseUci } from "chessops";
import { parseSan } from "chessops/san";
import { expect, test } from "vitest";
import { positionFromFen } from "../chessops";
import { classifyMove, offersMaterial } from "../classification";

const cp = (value: number) => ({ type: "cp" as const, value });

const line = (uci: string, value: number, multipv = 1, san = uci) => ({
    nodes: 1000,
    depth: 20,
    score: { value: cp(value), wdl: null },
    uciMoves: [uci],
    sanMoves: [san],
    multipv,
    nps: 1000,
});

test("best move stays best", () => {
    expect(
        classifyMove({
            playedUci: "e2e4",
            color: "white",
            prevLines: [line("e2e4", 30), line("d2d4", 25, 2)],
        }).quality,
    ).toBe("best");
});

test("small losses stay excellent", () => {
    expect(
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0), line("d2d4", -20, 2)],
        }).quality,
    ).toBe("excellent");
});

test("good loss is good", () => {
    expect(
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0), line("d2d4", -50, 2)],
        }).quality,
    ).toBe("good");
});

test("excellent and good expose a continuous score loss around their label boundary", () => {
    const classify = (played: number) =>
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0), line("d2d4", played, 2)],
        });
    const excellent = classify(-21);
    const good = classify(-22);
    expect(excellent.quality).toBe("excellent");
    expect(good.quality).toBe("good");
    expect(excellent.loss).toBeLessThan(good.loss!);
    expect(good.loss! - excellent.loss!).toBeLessThan(0.1);
});

test("inaccuracy, mistake and blunder thresholds", () => {
    expect(
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0), line("d2d4", -60, 2)],
        }).quality,
    ).toBe("inaccuracy");
    expect(
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0), line("d2d4", -150, 2)],
        }).quality,
    ).toBe("mistake");
    expect(
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0), line("d2d4", -400, 2)],
        }).quality,
    ).toBe("blunder");
});

test("classifies the only legal move without engine lines", () => {
    const [before] = positionFromFen("k5r1/8/8/8/8/8/8/7K w - - 0 1");
    expect(classifyMove({ playedUci: "h1h2", color: "white", before }).quality).toBe("forced");
});

test("a single promotion square still offers multiple legal moves", () => {
    const [before] = positionFromFen("4k3/P5r1/8/8/8/8/1r6/7K w - - 0 1");
    expect(
        classifyMove({
            playedUci: "a7a8q",
            color: "white",
            before,
            prevLines: [line("a7a8q", 10)],
        }).quality,
    ).toBe("best");
});

test("book moves remain book with no engine output", () => {
    expect(classifyMove({ playedUci: "e2e4", color: "white", isBook: true }).quality).toBe("book");
});

test("a move outside MultiPV falls back to the next position evaluation", () => {
    const result = classifyMove({
        playedUci: "h2h4",
        color: "white",
        prevLines: [line("e2e4", 0)],
        nextScore: cp(-150),
    });
    expect(result.evaluation).toEqual({ best: cp(0), played: cp(-150) });
    expect(result.quality).toBe("mistake");
});

test("a played candidate uses its same-search score for black", () => {
    const result = classifyMove({
        playedUci: "d7d5",
        color: "black",
        prevLines: [line("e7e5", 0), line("d7d5", 150, 2)],
        nextScore: cp(-50),
    });
    expect(result.evaluation).toEqual({ best: cp(0), played: cp(150) });
    expect(result.quality).toBe("mistake");
});

test("missing evaluations produce no quality", () => {
    expect(classifyMove({ playedUci: "e2e4", color: "white" }).quality).toBe("none");
});

test("a move that is the only candidate to save the position is great", () => {
    const input = { playedUci: "e2e4", color: "white" } as const;
    expect(
        classifyMove({
            ...input,
            prevLines: [line("e2e4", 0), line("d2d4", -300, 2)],
        }).quality,
    ).toBe("great");
    expect(
        classifyMove({
            ...input,
            prevLines: [line("e2e4", 0), line("d2d4", -50, 2)],
        }).quality,
    ).toBe("best");
    expect(
        classifyMove({
            ...input,
            prevLines: [line("e2e4", 0), { ...line("d2d4", -300, 2), depth: 19 }],
        }).quality,
    ).toBe("best");
});

test.each([
    { depth: 15, d5: 2, rookMove: 63 },
    { depth: 20, d5: -17, rookMove: 63 },
    { depth: 24, d5: 0, rookMove: 57 },
])("Sindarov's 12...d5 holds equality at depth $depth", ({ depth, d5, rookMove }) => {
    const [before] = positionFromFen(
        "r1bq2k1/pp1pp1bp/1nn2rp1/8/8/2N2NQ1/PPPB1PPP/2KR1B1R b - - 1 12",
    );
    expect(
        classifyMove({
            before,
            color: "black",
            playedUci: "d7d5",
            rating: 2782,
            prevLines: [
                { ...line("d7d5", d5), depth },
                { ...line("f6f5", rookMove, 2), depth },
            ],
        }).quality,
    ).toBe("great");
});

test("taking a verified opportunity to recover can be great even if a second move also works", () => {
    expect(
        classifyMove({
            playedUci: "e2e4",
            color: "white",
            prevLines: [line("e2e4", 10), line("d2d4", 0, 2)],
            previousEvaluation: { best: cp(-300), played: cp(10) },
        }).quality,
    ).toBe("great");
});

test("an ordinary recapture remains best", () => {
    const [before] = positionFromFen("4k3/8/8/3r4/2P5/8/8/4K3 w - - 0 1");
    expect(
        classifyMove({
            playedUci: "c4d5",
            color: "white",
            before,
            previousMove: parseUci("d8d5"),
            prevLines: [line("c4d5", 100), line("e1d1", -300, 2)],
        }).quality,
    ).toBe("best");
});

test("only a limited loss of a new winning opportunity is a miss", () => {
    const input = {
        playedUci: "d2d4",
        color: "white",
        prevLines: [line("e2e4", 310), line("d2d4", 70, 2)],
    } as const;
    expect(
        classifyMove({ ...input, previousEvaluation: { best: cp(0), played: cp(310) } }).quality,
    ).toBe("miss");
    expect(classifyMove(input).quality).toBe("mistake");
    expect(
        classifyMove({
            ...input,
            prevLines: [line("e2e4", 310), line("d2d4", -900, 2)],
            previousEvaluation: { best: cp(0), played: cp(310) },
        }).quality,
    ).toBe("blunder");
});

test.each([0, -300])("a new forced mate thrown away for %i cp is a blunder", (played) => {
    const mate = {
        ...line("e2e4", 0),
        score: { wdl: null, value: { type: "mate", value: 3 } as const },
    };
    expect(
        classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [mate, line("d2d4", played, 2)],
            previousEvaluation: { best: cp(10), played: mate.score.value },
        }).quality,
    ).toBe("blunder");
});

test("one PV supports an independently verified opportunity but implies no candidate gap", () => {
    const input = {
        playedUci: "e2e4",
        color: "white",
        prevLines: [line("e2e4", 10)],
    } as const;
    expect(classifyMove(input).quality).toBe("best");
    expect(
        classifyMove({ ...input, previousEvaluation: { best: cp(-300), played: cp(10) } }).quality,
    ).toBe("great");
});

test("a uniquely good recapture can be great when another recapture fails", () => {
    const [before] = positionFromFen("4k3/8/8/3r4/2P2N2/8/8/4K3 w - - 0 1");
    const input = {
        before,
        playedUci: "c4d5",
        color: "white",
        previousMove: parseUci("d8d5"),
    } as const;
    expect(
        classifyMove({ ...input, prevLines: [line("c4d5", 100), line("f4d5", -300, 2)] }).quality,
    ).toBe("great");
    expect(
        classifyMove({ ...input, prevLines: [line("c4d5", 100), line("e1d1", -150, 2)] }).quality,
    ).toBe("great");
    expect(
        classifyMove({ ...input, prevLines: [line("c4d5", 100), line("f4d5", 90, 2)] }).quality,
    ).toBe("best");
});

test("a stale played PV uses the next-position score at its effective depth", () => {
    const result = classifyMove({
        playedUci: "d2d4",
        color: "white",
        prevLines: [{ ...line("e2e4", 100), depth: 28 }, line("d2d4", -900, 2)],
        nextScore: cp(75),
        nextDepth: 24,
    });
    expect(result.depth).toBe(24);
    expect(result.evaluation?.played).toEqual(cp(75));
});

test("18.Nf1 stays best when comparable alternatives are winning", () => {
    const [before] = positionFromFen(
        "r1b2rk1/2p2p2/p3p2p/1p1pP3/5P1q/3B2N1/PPPQ2Pn/2K1R2R w - - 0 18",
    );
    expect(
        classifyMove({
            before,
            playedUci: "g3f1",
            color: "white",
            prevLines: [line("g3f1", 830), line("g3h5", 815, 2), line("h1h2", 810, 3)].map(
                (candidate) => ({ ...candidate, depth: 24 }),
            ),
            previousEvaluation: { best: cp(251), played: cp(830) },
        }).quality,
    ).toBe("best");
});

test("a temporary material drop in an equal trade is not an offer", () => {
    const position = Chess.default();
    for (const san of ["e4", "e5", "Nf3", "Nc6", "Bb5", "Bb4", "Nc3"]) {
        position.play(parseSan(position, san)!);
    }
    expect(offersMaterial(position, ["b4c3", "d2c3"], 300)).toBe(false);
});

test("PGN ratings do not move the threshold for a mistake or a critical defense", () => {
    for (const rating of [900, 1600, 2500]) {
        const input = {
            color: "white",
            rating,
            prevLines: [line("e2e4", 0), line("d2d4", -110, 2)],
        } as const;
        expect(classifyMove({ ...input, playedUci: "d2d4" }).quality).toBe("inaccuracy");
        expect(classifyMove({ ...input, playedUci: "e2e4" }).quality).toBe("great");
    }
});

test("a stale or absent runner-up cannot be replaced by the third choice", () => {
    const input = { playedUci: "e2e4", color: "white" } as const;
    const first = line("e2e4", 0);
    const second = line("d2d4", -20, 2);
    const third = line("b1c3", -400, 3);
    for (const prevLines of [
        [first, third],
        [first, { ...second, depth: 19 }, third],
        [first, { ...second, uciMoves: first.uciMoves }, third],
        [third, second, first],
    ]) {
        expect(classifyMove({ ...input, prevLines }).quality).toBe("best");
    }
    expect(classifyMove({ ...input, playedUci: "d2d4", prevLines: [second, third] }).quality).toBe(
        "none",
    );
});

test("Stockfish 19 keeps 12...d5 critical through small runner-up fluctuations", () => {
    // Complete MultiPV iterations at depths 12–26, white-relative centipawns.
    const scores = [
        [1, 68],
        [-12, 57],
        [0, 54],
        [1, 60],
        [1, 65],
        [-3, 67],
        [0, 50],
        [-3, 50],
        [0, 71],
        [-2, 73],
        [1, 55],
        [0, 45],
        [0, 61],
        [0, 60],
        [-1, 48],
    ];
    for (let i = 4; i < scores.length; i++) {
        const depth = 12 + i;
        const recentScores: BestMoves["recentScores"] = scores
            .slice(i - 4, i)
            .reverse()
            .map(([a, b]) => [cp(a), cp(b)]);
        const input = {
            color: "black" as const,
            playedUci: "d7d5",
            prevLines: [
                { ...line("d7d5", scores[i][0]), depth, recentScores },
                { ...line("f6f5", scores[i][1], 2), depth },
            ],
        };
        expect(classifyMove(input).quality).toBe("great");
        // A genuinely comparable new defense takes precedence immediately.
        expect(
            classifyMove({
                ...input,
                prevLines: [input.prevLines[0], { ...line("f6f5", 10, 2), depth }],
            }).quality,
        ).toBe("best");
    }
});

test("one borderline spike cannot establish an only move, but a decisive gap can", () => {
    const recentScores: BestMoves["recentScores"] = Array.from({ length: 4 }, () => [
        cp(0),
        cp(-5),
    ]);
    const first = { ...line("e2e4", 0), recentScores };
    const input = { playedUci: "e2e4", color: "white" } as const;
    expect(classifyMove({ ...input, prevLines: [first, line("d2d4", -70, 2)] }).quality).toBe(
        "best",
    );
    expect(classifyMove({ ...input, prevLines: [first, line("d2d4", -400, 2)] }).quality).toBe(
        "great",
    );
});

test("incomparable scores leave the move ungraded and out of the report", () => {
    for (const nextScore of [
        cp(200),
        cp(Number.NaN),
        { type: "dtz", value: -10 } as const,
        { type: "mate", value: 0 } as const,
    ]) {
        const verdict = classifyMove({
            playedUci: "d2d4",
            color: "white",
            prevLines: [line("e2e4", 0)],
            nextScore,
        });
        expect(verdict.quality).toBe("none");
        expect(verdict.evaluation).toBeUndefined();
    }
});

test("checkmate on the board proves optimal play even when absent from the search", () => {
    const after = Chess.default();
    for (const san of ["f3", "e5", "g4", "Qh4#"]) after.play(parseSan(after, san)!);
    const input = { after, playedUci: "d8h4", color: "black" } as const;
    for (const prevLines of [[], [line("d7d5", 0)]]) {
        const verdict = classifyMove({ ...input, prevLines });
        expect(verdict).toMatchObject({ isBest: true, bestUci: "d8h4", quality: "best" });
        expect(verdict.evaluation?.best).toEqual({ type: "mate", value: -1 });
    }
});
