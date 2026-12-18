import { Chess, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { beforeEach, expect, test } from "vitest";
import { createTreeStore } from "@/state/store/tree";
import { getGameStats, getMainLine, getPGN, innerParsePGN } from "@/utils/chess";
import {
    createNode,
    defaultTree,
    getDisplayedAnnotations,
    type TreeState,
} from "@/utils/treeReducer";

import { importMainline } from "./importMainline";

const store = createTreeStore();

beforeEach(() => {
    store.setState(defaultTree());
});

const e4 = parseUci("e2e4")!;
const d5 = parseUci("d7d5")!;
const treeE4D5: () => TreeState = () => ({
    ...defaultTree(),
    position: [0, 0],
    root: {
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        move: null,
        san: null,
        children: [
            {
                fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                move: e4,
                san: "e4",
                children: [
                    {
                        fen: "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
                        move: d5,
                        san: "d5",
                        clock: undefined,
                        children: [],
                        score: null,
                        depth: null,
                        halfMoves: 2,
                        shapes: [],
                        annotations: [],
                        comment: "",
                    },
                ],
                clock: undefined,
                score: null,
                depth: null,
                halfMoves: 1,
                shapes: [],
                annotations: [],
                comment: "",
            },
        ],
        score: null,
        depth: null,
        halfMoves: 0,
        shapes: [],
        annotations: [],
        comment: "",
    },
    report: {
        inProgress: false,
    },
});

const treeE4D5Nf3: () => TreeState = () => ({
    ...defaultTree(),
    position: [0, 0],
    root: {
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        move: null,
        san: null,
        children: [
            {
                fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                move: e4,
                san: "e4",
                children: [
                    {
                        fen: "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
                        move: d5,
                        san: "d5",
                        clock: undefined,
                        children: [],
                        score: null,
                        depth: null,
                        halfMoves: 2,
                        shapes: [],
                        annotations: [],
                        comment: "",
                    },
                ],
                clock: undefined,
                score: null,
                depth: null,
                halfMoves: 1,
                shapes: [],
                annotations: [],
                comment: "",
            },
            {
                fen: "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1",
                move: parseUci("g1f3")!,
                san: "Nf3",
                children: [],
                clock: undefined,
                score: null,
                depth: null,
                halfMoves: 1,
                shapes: [],
                annotations: [],
                comment: "",
            },
        ],
        score: null,
        depth: null,
        halfMoves: 0,
        shapes: [],
        annotations: [],
        comment: "",
    },
    report: {
        inProgress: false,
    },
});

const getNewState = () => {
    const s = store.getState();
    return {
        root: s.root,
        position: s.position,
        headers: s.headers,
        dirty: s.dirty,
        report: {
            inProgress: false,
        },
    };
};

test("should handle save", () => {
    store.setState({ dirty: true });
    store.getState().save();

    expect(getNewState()).toStrictEqual({ ...defaultTree(), dirty: false });
});

test("should handle setState", () => {
    store.getState().setState(treeE4D5());
    expect(getNewState()).toStrictEqual(treeE4D5());
});

test("should handle reset", () => {
    store.setState(treeE4D5());
    store.getState().reset();
    expect(getNewState()).toStrictEqual(defaultTree());
});

test("should handle setHeaders", () => {
    store.getState().setHeaders({
        ...defaultTree().headers,
        orientation: "black",
        start: [1],
    });

    expect(getNewState()).toStrictEqual({
        ...defaultTree(),
        dirty: true,
        headers: {
            ...defaultTree().headers,
            orientation: "black",
            start: [1],
        },
    });
});

test("should handle setStart", () => {
    store.getState().setStart([1]);

    expect(getNewState()).toStrictEqual({
        ...defaultTree(),
        dirty: true,
        headers: { ...defaultTree().headers, start: [1] },
    });
});

test("should handle makeMove", () => {
    store.getState().makeMove({ payload: e4 });

    expect(getNewState()).toStrictEqual({
        ...defaultTree(),
        dirty: true,
        position: [0],
        root: {
            ...defaultTree().root,
            children: [
                {
                    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                    move: e4,
                    san: "e4",
                    children: [],
                    score: null,
                    clock: undefined,
                    depth: null,
                    halfMoves: 1,
                    shapes: [],
                    annotations: [],
                    comment: "",
                },
            ],
        },
    });
});

test("should handle makeMoves", () => {
    store.getState().makeMoves({ payload: ["e4", "d5"] });

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        dirty: true,
        position: [0, 0],
    });
});

test("should handle goToStart", () => {
    store.setState(treeE4D5());
    store.getState().goToStart();

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [],
    });
});

test("should handle goToEnd", () => {
    store.setState({ ...treeE4D5(), position: [] });
    store.getState().goToEnd();

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [0, 0],
    });
});

test("should handle goToNext", () => {
    store.setState({ ...treeE4D5(), position: [] });
    store.getState().goToNext();

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [0],
    });
});

test("should handle goToPrevious", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().goToPrevious();

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [],
    });
});

test("should handle goToBranchEnd", () => {
    store.setState({ ...treeE4D5(), position: [] });
    store.getState().goToBranchEnd();

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [0, 0],
    });
});

test("should handle goToBranchStart", () => {
    store.setState({ ...treeE4D5(), position: [0, 0] });
    store.getState().goToBranchStart();

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [],
    });
});

test("should handle goToMove", () => {
    store.setState({ ...treeE4D5(), position: [] });
    store.getState().goToMove([0]);

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        position: [0],
    });
});

test("should handle deleteMove", () => {
    store.setState(treeE4D5());
    store.getState().deleteMove([0]);

    expect(getNewState()).toStrictEqual({ ...defaultTree(), dirty: true });
});

function variationFixture() {
    const tree = defaultTree();
    tree.root.children = ["e4", "d4", "c4"].map((san, index) => {
        const pos = Chess.default();
        const move = parseSan(pos, san)!;
        pos.play(move);
        const node = createNode({ fen: makeFen(pos.toSetup()), move, san, halfMoves: 1 });
        if (index > 0) {
            const reply = parseSan(pos, "e5")!;
            pos.play(reply);
            node.children.push(
                createNode({ fen: makeFen(pos.toSetup()), move: reply, san: "e5", halfMoves: 2 }),
            );
        }
        return node;
    });
    return tree;
}

test.each([
    [1, 2, 1],
    [2, 0, 1],
    [2, 1, 1],
] as const)("selected branch %i survives deleting sibling %i", (selected, deleted, expected) => {
    const tree = variationFixture();
    tree.position = [selected, 0];
    tree.headers.start = [selected, 0];
    const selectedFen = tree.root.children[selected].children[0].fen;
    store.setState(tree);
    store.getState().deleteMove([deleted]);
    expect(store.getState().position).toEqual([expected, 0]);
    expect(store.getState().currentNode()?.fen).toBe(selectedFen);
    expect(store.getState().headers.start).toEqual([expected, 0]);
});

test("deleting the selected variation returns to its parent and clears its start path", () => {
    const tree = variationFixture();
    tree.position = [1, 0];
    tree.headers.start = [1, 0];
    store.setState(tree);
    store.getState().deleteMove([1]);
    expect(store.getState().position).toEqual([]);
    expect(store.getState().currentNode().fen).toBe(tree.root.fen);
    expect(store.getState().headers.start).toBeUndefined();
});

test("deleting a later branch leaves an earlier selection and start unchanged", () => {
    const tree = variationFixture();
    tree.position = [0];
    tree.headers.start = [0];
    store.setState(tree);
    store.getState().deleteMove([2]);
    expect(store.getState().position).toEqual([0]);
    expect(store.getState().headers.start).toEqual([0]);
    expect(store.getState().currentNode().san).toBe("e4");
});

test("deleting within another branch leaves current and saved paths unchanged", () => {
    const tree = variationFixture();
    tree.position = [1, 0];
    tree.headers.start = [1, 0];
    store.setState(tree);
    store.getState().deleteMove([2, 0]);
    expect(store.getState().position).toEqual([1, 0]);
    expect(store.getState().headers.start).toEqual([1, 0]);
    expect(store.getState().currentNode().fen).toBe(tree.root.children[1].children[0].fen);
});

test("saved start is rebased even when the current selection is the parent", () => {
    const tree = variationFixture();
    tree.headers.start = [2, 0];
    store.setState(tree);
    store.getState().deleteMove([0]);
    expect(store.getState().position).toEqual([]);
    expect(store.getState().headers.start).toEqual([1, 0]);
    expect(store.getState().currentNode().fen).toBe(tree.root.fen);
});

test("should handle setAnnotation", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().setAnnotation("!");

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        dirty: true,
        position: [0],
        root: {
            ...treeE4D5().root,
            children: [
                {
                    ...treeE4D5().root.children[0],
                    annotations: ["!"],
                },
            ],
        },
    });
});

test("should handle setComment", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().setComment("test");

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        dirty: true,
        position: [0],
        root: {
            ...treeE4D5().root,
            children: [
                {
                    ...treeE4D5().root.children[0],
                    comment: "test",
                },
            ],
        },
    });
});

test("should handle setFen", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().setFen("rnbq1bnr/ppppkppp/8/4p3/4P3/8/PPPPKPPP/RNBQ1BNR w - - 2 3");

    expect(getNewState()).toStrictEqual({
        ...defaultTree(),
        dirty: true,
        root: {
            ...defaultTree().root,
            fen: "rnbq1bnr/ppppkppp/8/4p3/4P3/8/PPPPKPPP/RNBQ1BNR w - - 2 3",
        },
    });
});

test("should handle setScore", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().setScore(
        {
            value: {
                type: "mate",
                value: 1,
            },
            wdl: null,
        },
        17,
    );

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        dirty: false,
        position: [0],
        root: {
            ...treeE4D5().root,
            children: [
                {
                    ...treeE4D5().root.children[0],
                    depth: 17,
                    score: {
                        value: {
                            type: "mate",
                            value: 1,
                        },
                        wdl: null,
                    },
                },
            ],
        },
    });
});

test("should handle setShapes", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().setShapes([
        {
            brush: "red",
            orig: "e4",
            dest: "d5",
        },
    ]);

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        dirty: true,
        position: [0],
        root: {
            ...treeE4D5().root,
            children: [
                {
                    ...treeE4D5().root.children[0],
                    shapes: [
                        {
                            brush: "red",
                            orig: "e4",
                            dest: "d5",
                        },
                    ],
                },
            ],
        },
    });
});

test("should handle addAnalysis", () => {
    store.setState({ ...treeE4D5(), position: [0] });
    store.getState().addAnalysis([
        {
            best: [
                {
                    depth: 1,
                    multipv: 1,
                    nodes: 1,
                    score: {
                        value: {
                            type: "cp",
                            value: 10,
                        },
                        wdl: null,
                    },
                    nps: 1000,
                    sanMoves: ["e4"],
                    uciMoves: ["e2e4"],
                },
            ],
            novelty: false,
            is_sacrifice: false,
        },
        {
            best: [
                {
                    depth: 1,
                    multipv: 1,
                    nodes: 1,
                    score: {
                        value: {
                            type: "cp",
                            value: 20,
                        },
                        wdl: null,
                    },
                    nps: 1000,
                    sanMoves: ["d5"],
                    uciMoves: ["d7d5"],
                },
            ],
            novelty: false,
            is_sacrifice: false,
        },
    ]);

    expect(getNewState()).toStrictEqual({
        ...treeE4D5(),
        dirty: true,
        position: [0],
        root: {
            ...treeE4D5().root,
            children: [
                {
                    ...treeE4D5().root.children[0],
                    depth: 1,
                    engineAnnotation: null,
                    engineQuality: undefined,
                    book: false,
                    reportQuality: "best",
                    reportDepth: 1,
                    reportEvaluation: {
                        bestUci: "e2e4",
                        best: { type: "cp", value: 10 },
                        played: { type: "cp", value: 10 },
                    },
                    score: {
                        value: {
                            type: "cp",
                            value: 20,
                        },
                        wdl: null,
                    },
                },
            ],
            depth: 1,
            score: {
                value: {
                    type: "cp",
                    value: 10,
                },
                wdl: null,
            },
        },
    });
});

test("should handle setEngineJudgment without dirtying the game", () => {
    store.setState({ ...treeE4D5(), position: [0, 0] });
    store.getState().setEngineJudgment({ annotation: "?!", book: false, path: [0, 0] });

    const state = getNewState();
    expect(state.dirty).toBe(false);
    expect(store.getState().root.children[0].children[0].engineAnnotation).toBe("?!");
    expect(store.getState().root.children[0].children[0].book).toBe(false);

    // A stale path must not modify another node.
    store.getState().setEngineJudgment({ annotation: "??", path: [0] });
    expect(store.getState().root.children[0].engineAnnotation).toBeUndefined();
});

test("should add engine annotations for bad moves from the report", () => {
    store.setState({ ...treeE4D5(), position: [0, 0] });
    store
        .getState()
        .addAnalysis(
            [lineAnalysis(["e2e4"], 10), lineAnalysis(["g8f6"], 0), lineAnalysis(["g1f3"], 400)],
            { showVariations: false },
        );

    // Black played d5 although the engine wanted Nf6, giving white a big edge.
    expect(store.getState().root.children[0].children[0].annotations).toContain("??");
});

test("a new report replaces the basic annotations of the previous one", () => {
    const tree = treeE4D5();
    tree.root.children[0].annotations = ["!!"];
    store.setState(tree);
    store
        .getState()
        .addAnalysis(
            [lineAnalysis(["e2e4"], 10), lineAnalysis(["g8f6"], 0), lineAnalysis(["g1f3"], 400)],
            { showVariations: false },
        );

    // e4 is the engine's best move now, so the stale brilliancy is gone.
    expect(store.getState().root.children[0].annotations).not.toContain("!!");
});

test("should mark report book moves and not classify them", () => {
    store.setState({ ...treeE4D5(), position: [0, 0] });
    store
        .getState()
        .addAnalysis(
            [
                lineAnalysis(["e2e4"], 10, { book: true }),
                lineAnalysis(["g8f6"], 0, { book: true }),
                lineAnalysis(["g1f3"], 400, { book: true }),
            ],
            { showVariations: false },
        );

    const child = store.getState().root.children[0].children[0];
    expect(child.book).toBe(true);
    expect(child.annotations).toEqual([]);
});

test("a report annotates Sindarov's 12...d5 and 13...Rxf3 using the existing MultiPV", () => {
    const tree = defaultTree("r1bq2k1/pp1pp1bp/1nn2rp1/8/8/2N2NQ1/PPPB1PPP/2KR1B1R b - - 1 12");
    tree.headers.black_elo = 2782;
    store.setState(tree);
    store.getState().makeMoves({ payload: ["d5", "Be3", "Rxf3", "Qxf3"] });
    const analysis = (depth: number, entries: [string, number][]) => ({
        novelty: false,
        is_sacrifice: false,
        best: entries.map(([pv, score], i) => ({
            ...lineAnalysis(pv.split(" "), score).best[0],
            depth,
            multipv: i + 1,
        })),
    });
    // Stockfish 19, three lines per position, one second for each search.
    store.getState().addAnalysis([
        analysis(15, [
            ["d7d5 h2h4 h7h5", 2],
            ["f6f5 h2h4 d7d5", 63],
            ["d7d6 h2h4 h7h5", 84],
        ]),
        analysis(18, [
            ["h2h4 h7h5 d2g5", 0],
            ["d2g5 f6f7 h2h4", 0],
            ["d2e3 f6f3 g3f3", -30],
        ]),
        analysis(16, [
            ["f6f3 g3f3 d5d4", -13],
            ["f6f5 h2h4 d5d4", 10],
            ["f6f8 h2h4 d5d4", 18],
        ]),
        analysis(17, [
            ["g2f3 d5d4", -2],
            ["g3f3 d5d4 c3b5", -29],
            ["e3b6 f3g3 b6d8", -487],
        ]),
        analysis(19, [
            ["d5d4 c3b5 c8f5", -35],
            ["c8e6 e3b6 d8b6", 155],
            ["e7e6 h2h4", 223],
        ]),
    ]);
    expect(store.getState().getNode([0])).toMatchObject({
        reportQuality: "great",
        annotations: ["!"],
    });
    expect(store.getState().getNode([0, 0, 0])).toMatchObject({
        reportQuality: "brilliant",
        annotations: ["!!"],
    });
});

test("report phase accuracy uses the played candidate from the same engine search", () => {
    store.setState(treeE4D5());
    store.getState().addAnalysis([
        lineAnalysis(["e2e4"], 10),
        {
            ...lineAnalysis(["e7e5"], 0),
            best: [
                ...lineAnalysis(["e7e5"], 0).best,
                { ...lineAnalysis(["d7d5"], 400).best[0], multipv: 2 },
            ],
        },
        lineAnalysis(["g1f3"], -10),
    ]);
    const { phaseAccuracy, whiteAccuracy, blackAccuracy } = getGameStats(store.getState().root);
    expect(whiteAccuracy).toBe(100);
    if (blackAccuracy === null) throw new Error("Expected Black to have a graded move");
    expect(blackAccuracy).toBeLessThan(50);
    expect(phaseAccuracy.opening).toEqual({
        white: { accuracy: whiteAccuracy, moves: 1 },
        black: { accuracy: expect.closeTo(blackAccuracy, 10), moves: 1 },
    });
    expect(phaseAccuracy.endgame).toEqual({ white: null, black: null });
});

test("report move counts ignore live ratings until regenerated but reflect manual glyphs", () => {
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"] });
    const blackExcellent = lineAnalysis(["d7d5"], 0);
    blackExcellent.best.push({ ...lineAnalysis(["e7e5"], 10).best[0], multipv: 2 });
    const whiteGood = lineAnalysis(["d2d4"], 0);
    whiteGood.best.push({ ...lineAnalysis(["g1f3"], -40).best[0], multipv: 2 });
    const report = [
        lineAnalysis(["e2e4"], 0),
        blackExcellent,
        whiteGood,
        lineAnalysis(["b8c6"], 0),
        lineAnalysis(["f1b5"], 0, { book: true }),
    ];
    store.getState().addAnalysis(report);
    const actions = store.getState();
    actions.goToMove([0]);
    actions.setEngineJudgment({ quality: "book", book: true });
    actions.goToMove([0, 0, 0, 0, 0]);
    actions.setEngineJudgment({ quality: "excellent" });
    actions.goToMove([0, 0, 0, 0, 0, 0]);
    actions.setEngineJudgment({ quality: "good" });
    actions.goToEnd();
    actions.setEngineJudgment({ quality: "book", book: true });
    actions.goToStart();
    actions.makeMove({ payload: "d4" });
    actions.setEngineJudgment({ quality: "best" });

    const stats = () => getGameStats(store.getState().root);
    expect(stats().positiveMoveCounts).toEqual({
        white: { best: 1, excellent: 0, good: 1 },
        black: { best: 0, excellent: 1, good: 0 },
    });
    expect(stats().blackBook).toBe(1);
    expect(stats().whiteBook).toBe(0);
    actions.goToMove([0, 0, 0]);
    actions.setAnnotation("⊗");
    expect(stats().whiteAnnotations["⊗"]).toBe(1);
    expect(stats().positiveMoveCounts.white.good).toBe(0);

    actions.addAnalysis(report.map((position) => ({ ...position, book: false })));
    expect(stats().blackBook).toBe(0);
    expect(stats().positiveMoveCounts.black.best).toBe(1);
});

test("saving and reopening a report restores the grades and comparisons without live overrides", () => {
    const actions = store.getState();
    actions.makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"] });
    const excellent = lineAnalysis(["d7d5"], 0);
    excellent.best.push({ ...lineAnalysis(["e7e5"], 10).best[0], multipv: 2 });
    const good = lineAnalysis(["d2d4"], 0);
    good.best.push({ ...lineAnalysis(["g1f3"], -40).best[0], multipv: 2 });
    actions.addAnalysis([
        lineAnalysis(["e2e4"], 0),
        excellent,
        good,
        lineAnalysis(["b8c6"], 0),
        lineAnalysis(["f1b5"], 0, { book: true }),
        lineAnalysis(["g8f6"], 0),
        lineAnalysis(["b5a4"], 400),
    ]);
    actions.goToMove([0, 0]);
    actions.setComment("Main idea [%other tag]");
    actions.setEngineJudgment({ quality: "great", annotation: "!" });
    actions.setScore({ value: { type: "cp", value: 63 }, wdl: null }, 32);
    const original = store.getState();
    const options = { headers: original.headers, glyphs: true, comments: true, variations: true };
    const saved = getPGN(original.root, { ...options, extraMarkups: true });
    const reopened = importMainline(saved);
    expect(getGameStats(reopened.root)).toEqual(getGameStats(original.root));
    const black = reopened.root.children[0].children[0];
    expect(black).toMatchObject({
        annotations: [],
        comment: "Main idea [%other tag]",
        depth: 32,
        reportDepth: 18,
        reportQuality: "excellent",
        reportEvaluation: {
            best: { type: "cp", value: 0 },
            played: { type: "cp", value: 10 },
            bestUci: "d7d5",
            runnerUp: { type: "cp", value: 10 },
        },
    });
    expect(black.engineQuality).toBeUndefined();
    expect(getDisplayedAnnotations(black)).toEqual([]);
    expect(getPGN(reopened.root, { ...options, extraMarkups: true })).toBe(saved);
    const clean = getPGN(reopened.root, { ...options, extraMarkups: false });
    expect(clean).not.toContain("[%ecq");
    expect(clean).toContain("Main idea [%other tag]");
    expect(clean).toContain("a6 $4");
});

test("report markers respect variation boundaries, empty evaluations, and unknown directives", () => {
    const { root } = innerParsePGN([
        { type: "San", value: "e4" },
        { type: "Comment", value: "[%ecq 1 book -] [%clk 0:03:01]" },
        { type: "ParenOpen" },
        { type: "San", value: "d4" },
        { type: "Comment", value: "[%ecq 1 best 21 -10 -10]" },
        { type: "ParenClose" },
        { type: "San", value: "e5" },
        { type: "Comment", value: "[%ecq 1 unknown 18] [%ecq 2 best 17] [%ecq 1 best 18 10]" },
    ]);
    const [e4, d4] = root.children;
    expect(e4).toMatchObject({ reportQuality: "book", book: true, clock: 181, comment: "" });
    expect(e4.reportEvaluation).toBeNull();
    expect(e4.reportDepth).toBeUndefined();
    expect(d4.reportQuality).toBe("best");
    expect(getGameStats(root).positiveMoveCounts.white.best).toBe(0);
    expect(e4.children[0].reportQuality).toBeUndefined();
    expect(e4.children[0].comment).toBe("[%ecq 1 unknown 18] [%ecq 2 best 17] [%ecq 1 best 18 10]");
});

test("phase accuracy handles a black-to-move start and a middlegame-to-endgame transition", () => {
    store.setState(defaultTree("r3k2r/8/1q6/8/8/2B5/1N6/R3K2R b - - 0 20"));
    store.getState().makeMoves({ payload: ["h8g8", "h1g1", "b6b2", "c3b2"] });
    store
        .getState()
        .addAnalysis([
            lineAnalysis(["h8g8"], 10),
            lineAnalysis(["h1g1"], 20),
            lineAnalysis(["b6b2"], 30),
            lineAnalysis(["c3b2"], 40),
            lineAnalysis(["a8b8"], 50),
        ]);
    const { phaseAccuracy } = getGameStats(store.getState().root);
    const score = { accuracy: 100, moves: 1 };
    expect(phaseAccuracy).toEqual({
        opening: { white: null, black: null },
        middlegame: { white: score, black: score },
        endgame: { white: score, black: score },
    });
});

test("performance Elo needs paired report evidence and ignores both ratings and the result", () => {
    const moves =
        "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 c4 c6".split(" ");
    const actions = store.getState();
    const score = { value: { type: "cp" as const, value: 0 }, wdl: null };
    actions.setScore(score, 18);
    for (const move of moves) {
        actions.makeMove({ payload: move });
        actions.setScore(score, 18);
    }
    const headers = {
        ...store.getState().headers,
        white_elo: 1500,
        black_elo: 2200,
        result: "1-0" as const,
    };
    const stats = (gameHeaders: TreeState["headers"] = headers) =>
        getGameStats(store.getState().root, gameHeaders);
    expect(stats().whiteAccuracy).toBeCloseTo(100);
    expect(stats().whiteEstimatedRating).toBe(0);

    const mainLine = getMainLine(store.getState().root);
    expect(mainLine).toHaveLength(moves.length);
    const report = [...mainLine, "b1c3"].map((uci) => lineAnalysis([uci], 0));
    actions.addAnalysis(report);
    const whiteEstimate = stats().whiteEstimatedRating;
    expect(whiteEstimate).toBeGreaterThan(1500);
    const profile = stats().whitePerformanceProfile;
    expect(profile.games).toBe(1);
    expect(profile.rating).toBe(whiteEstimate);
    expect(profile.interval).toBeNull();
    expect(profile.decisions).toBeGreaterThan(0);
    expect(
        profile.phases.opening.decisions +
            profile.phases.middlegame.decisions +
            profile.phases.endgame.decisions,
    ).toBe(profile.decisions);
    const saved = getPGN(store.getState().root, {
        headers,
        glyphs: true,
        comments: false,
        extraMarkups: true,
        variations: false,
    });
    expect(getGameStats(importMainline(saved).root, headers)).toEqual(stats());
    expect(stats({ ...headers, black_elo: 1100, result: "0-1" }).whiteEstimatedRating).toBe(
        whiteEstimate,
    );
    for (const white_elo of [undefined, 650, 2800]) {
        expect(stats({ ...headers, white_elo }).whiteEstimatedRating).toBe(whiteEstimate);
    }
    actions.goToMove([0]);
    actions.setEngineJudgment({ quality: "book", book: true });
    expect(stats().whiteEstimatedRating).toBe(whiteEstimate);

    actions.addAnalysis(report.map((row) => ({ ...row, book: true })));
    expect(stats().whiteAccuracy).toBeCloseTo(100);
    expect(stats().whiteEstimatedRating).toBe(0);
    expect(stats().whitePerformanceProfile.decisions).toBe(0);
    actions.addAnalysis(
        report.map((row) => ({
            ...row,
            best: row.best.map((line) => ({ ...line, depth: 10 })),
        })),
    );
    expect(stats().whiteEstimatedRating).toBe(0);
});

test("one zero does not collapse a four-move endgame", () => {
    store.setState(defaultTree("r3k3/8/8/8/8/8/8/R3K3 w - - 0 1"));
    const moves = ["e1f1", "e8f8", "a1b1", "a8b8", "f1g1", "f8g8", "b1a1"];
    store.getState().makeMoves({ payload: moves });
    const analysis = [...moves, "b8a8"].map((uci) => lineAnalysis([uci], 0));
    analysis[6].best = [
        lineAnalysis(["b1b2"], 1000).best[0],
        { ...lineAnalysis([moves[6]], -1000).best[0], multipv: 2 },
    ];
    store.getState().addAnalysis(analysis);
    const { phaseAccuracy, whiteAccuracy } = getGameStats(store.getState().root);
    expect(whiteAccuracy).toBe(phaseAccuracy.endgame.white?.accuracy);
    expect(phaseAccuracy.endgame.white?.moves).toBe(4);
    expect(phaseAccuracy.endgame.white?.accuracy).toBeCloseTo(51.56, 2);
    expect(phaseAccuracy.endgame.black).toEqual({ accuracy: 100, moves: 3 });
});

test("live judgement overrides the displayed report glyph while retaining the report", () => {
    store.getState().makeMove({ payload: "e4" });
    const root = lineAnalysis(["e2e4"], 0);
    root.best.push({ ...lineAnalysis(["d2d4"], -300).best[0], multipv: 2 });
    store.getState().addAnalysis([root, lineAnalysis(["e7e5"], 0)]);
    store.getState().save();
    expect(store.getState().currentNode().reportQuality).toBe("great");
    expect(getDisplayedAnnotations(store.getState().currentNode())).toEqual(["!"]);
    store.getState().setEngineJudgment({ quality: "best", path: [0] });
    expect(getDisplayedAnnotations(store.getState().currentNode())).toEqual([]);
    expect(store.getState().currentNode().annotations).toEqual(["!"]);
    expect(store.getState().dirty).toBe(false);
    store.getState().setEngineJudgment({ path: [0] });
    expect(getDisplayedAnnotations(store.getState().currentNode())).toEqual(["!"]);
});

test("a shorter report clears stale scores and verdicts from its uncovered moves", () => {
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    const root = lineAnalysis(["e2e4"], 0);
    const afterFirst = lineAnalysis(["e7e5"], 0);
    const afterSecond = lineAnalysis(["g1f3"], 0);
    store.getState().addAnalysis([root, afterFirst, afterSecond]);
    expect(store.getState().getNode([0, 0])?.reportDepth).toBe(18);
    store.getState().addAnalysis([root, afterFirst]);
    const node = store.getState().getNode([0, 0]);
    expect(node?.reportQuality).toBeUndefined();
    expect(node?.reportEvaluation).toBeUndefined();
    expect(node?.reportDepth).toBeUndefined();
    expect(node?.score).toBeNull();
    expect(getGameStats(store.getState().root).phaseAccuracy.opening.black).toBeNull();
});

test("the report scores a checkmating move even without an engine evaluation of the final board", () => {
    store.getState().makeMoves({ payload: ["f3", "e5", "g4", "Qh4#"] });
    store
        .getState()
        .addAnalysis([
            lineAnalysis(["f2f3"], 10),
            lineAnalysis(["e7e5"], 20),
            lineAnalysis(["g2g4"], -20),
            lineAnalysis(["d8h4"], -1000),
            { best: [], novelty: false, is_sacrifice: false },
        ]);
    const { root } = store.getState();
    expect(store.getState().getNode([0, 0, 0, 0])?.reportEvaluation?.played).toEqual({
        type: "mate",
        value: -1,
    });
    expect(getGameStats(root).phaseAccuracy.opening.black).toEqual({ accuracy: 100, moves: 2 });
    const saved = getPGN(root, {
        headers: store.getState().headers,
        glyphs: true,
        comments: true,
        extraMarkups: true,
        variations: true,
    });
    expect(getGameStats(importMainline(saved).root)).toEqual(getGameStats(root));
});

test("legacy position evaluations never bridge a gap in coverage", () => {
    const { root } = treeE4D5();
    root.children[0].children[0].score = { value: { type: "cp", value: 200 }, wdl: null };
    expect(getGameStats(root).phaseAccuracy.opening).toEqual({ white: null, black: null });
});

function lineAnalysis(
    uciMoves: string[],
    score: number,
    { book = false }: { book?: boolean } = {},
) {
    return {
        best: [
            {
                depth: 18,
                multipv: 1,
                nodes: 1,
                score: { value: { type: "cp" as const, value: score }, wdl: null },
                nps: 1000,
                sanMoves: [uciMoves[0]],
                uciMoves,
            },
        ],
        novelty: false,
        is_sacrifice: false,
        book,
    };
}

test("should handle promoteVariation", () => {
    store.setState(treeE4D5Nf3());
    store.getState().promoteVariation([1]);

    expect(getNewState()).toStrictEqual({
        ...treeE4D5Nf3(),
        dirty: true,
        position: [0],
        root: {
            ...treeE4D5Nf3().root,
            children: [
                {
                    ...treeE4D5Nf3().root.children[1],
                },
                {
                    ...treeE4D5Nf3().root.children[0],
                },
            ],
        },
    });
});

test("an inconsistent search is neither an Excellent move nor a perfect legacy fallback", () => {
    store.getState().makeMove({ payload: "d4" });
    store.getState().addAnalysis([lineAnalysis(["e2e4"], 0), lineAnalysis(["d7d5"], 300)]);
    const { root } = store.getState();
    expect(root.children[0].reportQuality).toBe("none");
    expect(root.children[0].reportEvaluation).toBeNull();
    const stats = getGameStats(root);
    expect(stats.whiteAccuracy).toBeNull();
    expect(stats.phaseAccuracy.opening.white).toBeNull();
    expect(stats.positiveMoveCounts.white.excellent).toBe(0);
});

test("a real zero is retained in both the phase and total, distinct from no evidence", () => {
    store.getState().makeMove({ payload: "d4" });
    store.getState().addAnalysis([lineAnalysis(["e2e4"], 1000), lineAnalysis(["d7d5"], -1000)]);
    const stats = getGameStats(store.getState().root);
    expect(stats.whiteAccuracy).toBe(0);
    expect(stats.blackAccuracy).toBeNull();
    expect(stats.phaseAccuracy.opening.white).toEqual({ accuracy: 0, moves: 1 });
});
