import { INITIAL_FEN } from "chessops/fen";
import { beforeEach, expect, test, vi } from "vitest";
import type { NormalizedGame } from "@/bindings";
import { query_games } from "../db";
import { phaseAtPly } from "../phase";
import {
    loadTrainingReview,
    preferOpeningDeparture,
    reviewTrainingGame,
    sampleTrainingGame,
    trainingStartDate,
    trainingTimingGroup,
} from "../trainingReview";

vi.mock("../db", () => ({ query_games: vi.fn() }));
const queryGames = vi.mocked(query_games);
const source = { file: "personal.db", player: "Alice" };

function game(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id: 1,
        site: "Chess.com",
        event: "Live Chess",
        result: "1-0",
        date: "2026.11.01",
        time: "13:09:25",
        fen: INITIAL_FEN,
        white: "Alice",
        black: "Bob",
        moves: "1. e4 e5 2. Nf3 Nc6 1-0",
        time_control: "600",
        ...overrides,
    };
}

beforeEach(() => {
    queryGames.mockReset();
});

test("uses only the selected player's mainline and returns a 1-based ply", () => {
    const entry = reviewTrainingGame(
        game({
            white: "Bob",
            black: "ALICE",
            moves: "1. e4 {[%emt 0:03:00]} e5 {[%clk 0:09:58.5]} (1... c5 {[%emt 0:04:00]}) 2. Nf3 Nc6 {[%emt 0:01:14.5]} 1-0",
        }),
        source,
        "rapid",
    );

    expect(entry).toMatchObject({
        color: "black",
        totalMoves: 2,
        timedMoves: 2,
        longestMove: { ply: 4, san: "Nc6", elapsed: 74.5, estimated: false },
    });
});

test("prefers recorded elapsed time and only infers from contiguous same-color clocks", () => {
    const entry = reviewTrainingGame(
        game({
            time_control: "900+10",
            moves: "1. e4 {[%clk 0:15:05.5]} e5 2. Nf3 {[%clk 0:15:10.5]} Nc6 3. Bb5 a6 4. Ba4 {[%clk 0:09:00]} Nf6 5. O-O {[%clk 0:08:55]} Be7 6. Re1 {[%clk 0:08:54]} {[%emt 0:00:02]} b5 1-0",
        }),
        source,
        "rapid",
    );

    expect(entry).toMatchObject({
        totalMoves: 6,
        timedMoves: 4,
        longestMove: { ply: 9, san: "O-O", elapsed: 15, estimated: true },
    });
});

test("keeps games without clocks for coverage and drops implausible clock differences", () => {
    expect(reviewTrainingGame(game(), source, "rapid")).toMatchObject({
        totalMoves: 2,
        timedMoves: 0,
    });
    const entry = reviewTrainingGame(
        game({
            moves: "1. e4 {[%clk 0:09:55]} e5 2. Nf3 {[%clk 0:10:00]} Nc6 1-0",
        }),
        source,
        "rapid",
    );
    expect(entry).toMatchObject({ timedMoves: 1, longestMove: { ply: 1, elapsed: 5 } });
});

test("filters unfinished games, unsupported starting positions, and other time controls", () => {
    for (const incomplete of [
        game({ result: "*" }),
        game({ time_control: "40/7200:3600" }),
        game({ time_control: "" }),
        game({ time_control: "180+2" }),
        game({ fen: "8/8/8/1k6/8/5K2/8/8 w - - 0 1" }),
        game({ white: "Opponent" }),
    ]) {
        expect(reviewTrainingGame(incomplete, source, "rapid")).toBeUndefined();
    }
    expect(reviewTrainingGame(game({ time_control: "180+2" }), source, "blitz")).toBeDefined();
});

test("searches past a page of blitz and keeps the better timed copy of a game", async () => {
    const duplicate = game({
        id: 9,
        site: "https://lichess.org/abcdefgh",
        moves: "1. e4 {[%clk 0:09:18]} e5 1-0",
    });
    queryGames.mockImplementation(async (file, query) => {
        if (file === "second.db") {
            return { data: [duplicate], count: null };
        }
        if (query.options?.page === 1) {
            return {
                data: Array.from({ length: 100 }, (_, id) => game({ id, time_control: "180+2" })),
                count: null,
            };
        }
        return { data: [game({ site: "https://lichess.org/abcdefgh/white" })], count: null };
    });

    const review = await loadTrainingReview(
        [source, { ...source, file: "second.db" }],
        "rapid",
        "2026.09.04",
    );
    expect(queryGames).toHaveBeenCalledWith(
        source.file,
        expect.objectContaining({
            player1: "Alice",
            sides: "Any",
            start_date: "2026.09.04",
            options: expect.objectContaining({ page: 2 }),
        }),
    );
    expect(review).toMatchObject({
        games: 1,
        gamesWithTime: 1,
        totalMoves: 1,
        timedMoves: 1,
        moves: [{ database: "second.db", move: { ply: 1, elapsed: 42 } }],
    });
});

test("includes the current date in the selected number of days", () => {
    expect(trainingStartDate(90, new Date("2026-12-02T12:00:00Z"))).toBe("2026.09.04");
});

test("importing a newer game preserves older games' requested engine comparisons", async () => {
    const older = game({
        moves: "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 1-0",
    });
    const newer = game({ id: 2, date: "2026.11.02" });
    queryGames
        .mockResolvedValueOnce({ data: [older], count: null })
        .mockResolvedValueOnce({ data: [newer, older], count: null });
    const before = await loadTrainingReview([source], "rapid", "2026.11.01");
    const after = await loadTrainingReview([source], "rapid", "2026.11.01");
    expect(after.samples.map(({ review }) => review.game.id)).toEqual([newer.id, older.id]);
    expect(after.samples[1].input).toEqual(before.samples[0].input);
    expect(after.samples[1].preferBookDeparture).toBe(before.samples[0].preferBookDeparture);
});

test("samples the player's long think and a quick decision only with enough known time left", () => {
    const review = reviewTrainingGame(
        game({
            time_control: "600+5",
            moves:
                "1. e4 {[%clk 0:10:04]} e5 2. Nf3 {[%clk 0:10:05]} Nc6 " +
                "3. Bb5 {[%clk 0:09:20]} a6 4. Ba4 {[%clk 0:09:23]} Nf6 " +
                "5. O-O {[%clk 0:09:21]} Be7 6. Re1 {[%clk 0:00:28]} b5 " +
                "7. Bb3 {[%emt 0:00:00]} d6 8. c3 {[%emt 0:00:00]} O-O 1-0",
        }),
        source,
        "rapid",
    )!;
    const sample = sampleTrainingGame(review)!;
    expect(sample.input.candidates).toEqual([
        { ply: 11, kind: "longThink" },
        { ply: 9, kind: "quick" },
        { ply: 13, kind: "ordinary" },
    ]);
    const departure = preferOpeningDeparture(sample, 7);
    expect(departure.input.candidates).toEqual([
        { ply: 11, kind: "longThink" },
        { ply: 9, kind: "quick" },
        { ply: 7, kind: "ordinary" },
    ]);
    for (const ply of [8, 9, 11, undefined, 99]) {
        expect(preferOpeningDeparture(sample, ply)).toBe(sample);
    }
    expect(sample.input.moves[8]).toBe("e1h1");
    expect(review.decisions[4].timing).toMatchObject({
        clockBefore: 563,
        elapsed: 7,
        estimated: true,
    });
});

test("adds one separated quick sample and preserves the supplement when sampling a departure", () => {
    const review = reviewTrainingGame(
        game({
            moves:
                "1. e4 d5 2. exd5 Nf6 3. Nf3 Nxd5 4. Bc4 Nc6 5. O-O Bf5 6. d4 e6 " +
                "7. Bxd5 exd5 8. Re1+ Be7 9. c3 O-O 10. Bf4 Bd6 11. Bxd6 Qxd6 " +
                "12. Nbd2 Rae8 13. Qb3 1-0",
        }),
        source,
        "rapid",
    )!;
    review.identity = "coverage";
    const times = new Map([[5, 60], [9, 1], [11, 2], [23, 4]]);
    const decisions = review.decisions.map((decision) => ({
        ...decision,
        timing: {
            ...decision,
            elapsed: times.get(decision.ply) ?? 12,
            estimated: false,
            clockBefore: 300,
        },
    }));
    const sample = sampleTrainingGame({ ...review, decisions })!;
    expect(sample.input.candidates).toEqual([
        { ply: 5, kind: "longThink" },
        { ply: 9, kind: "quick" },
        { ply: 19, kind: "ordinary" },
        { ply: 23, kind: "quick" },
    ]);

    const lowClockDecisions = decisions.map((decision) =>
        decision.ply === 23
            ? { ...decision, timing: { ...decision.timing, clockBefore: 29 } }
            : decision,
    );
    const fallback = sampleTrainingGame({ ...review, decisions: lowClockDecisions })!;
    expect(fallback.input.candidates).toEqual([
        ...sample.input.candidates.slice(0, 3),
        { ply: 25, kind: "ordinary" },
    ]);
    expect(preferOpeningDeparture(fallback, 7).input.candidates).toEqual([
        ...sample.input.candidates.slice(0, 2),
        { ply: 7, kind: "ordinary" },
        { ply: 25, kind: "ordinary" },
    ]);
    expect(preferOpeningDeparture(sample, 23).input.candidates).toEqual([
        ...sample.input.candidates.slice(0, 2),
        { ply: 23, kind: "ordinary" },
        { ply: 19, kind: "ordinary" },
    ]);
});

test("timing groups distinguish the ten-second boundary, clock pressure and missing time", () => {
    const timing = { ply: 10, san: "Be7", estimated: true, elapsed: 10, clockBefore: 107 };
    expect(trainingTimingGroup(timing, 120)).toBe("quick");
    expect(trainingTimingGroup({ ...timing, elapsed: 10.1 }, 120)).toBe("longThink");
    expect(trainingTimingGroup({ ...timing, clockBefore: 29 }, 120)).toBe("ordinary");
    expect(trainingTimingGroup({ ...timing, clockBefore: undefined }, 120)).toBe("ordinary");
    expect(trainingTimingGroup({ ...timing, elapsed: 14 }, 600)).toBe("ordinary");
    expect(trainingTimingGroup({ ...timing, elapsed: 15 }, 600)).toBe("longThink");
    expect(trainingTimingGroup(undefined, 120)).toBe("untimed");
});

test("untimed games can contribute an ordinary decision and illegal moves cannot enter the engine", () => {
    const review = reviewTrainingGame(game(), source, "rapid")!;
    expect(sampleTrainingGame(review)?.input.candidates).toEqual([{ ply: 1, kind: "ordinary" }]);
    const illegal = reviewTrainingGame(game({ moves: "1. e4 e5 2. Qh8 1-0" }), source, "rapid")!;
    expect(sampleTrainingGame(illegal)).toBeUndefined();
});

test("gives the endgame its share of general samples and counts legal middlegame opportunities", () => {
    const review = reviewTrainingGame(
        game({
            moves: `
        1. e4 d5 2. exd5 Nf6 3. Nf3 Nxd5 4. Bc4 Nc6 5. O-O Bf5 6. d4 e6
        7. Bxd5 exd5 8. Re1+ Be7 9. c3 O-O 10. Bf4 Bd6 11. Bxd6 Qxd6 12. Nbd2 Rae8
        13. Qb3 Na5 14. Qa4 Rxe1+ 15. Rxe1 b6 16. b4 Nc4 17. Qxa7 Nxd2 18. Nxd2 Qc6
        19. Qa3 Ra8 20. Qb3 h6 21. Nf3 Qa4 22. Qxa4 Rxa4 23. h3 Rxa2 24. Re8+ Kh7
        25. Re7 Ra1+ 26. Kh2 c6 27. Rxf7 Be4 28. Rc7 Rf1 29. Rxc6 Rxf2 30. Rxb6 Bxf3
        31. Kg3 Rf1 32. gxf3 Rc1 33. Rc6 1-0
    `,
        }),
        source,
        "rapid",
    )!;
    const sample = sampleTrainingGame(review)!;
    const [decision] = sample.input.candidates;
    expect(decision.kind).toBe("ordinary");
    expect(phaseAtPly(sample.phases, decision.ply)).toBe("endgame");
    expect(phaseAtPly(sample.phases, sample.phases.endgamePly! - 1)).toBe("middlegame");
    expect(sample.style).toEqual({
        check: { available: 0, played: 0 },
        capture: { available: 5, played: 2 },
        queenTrade: { available: 0, played: 0 },
    });
});
