import { parseSquare } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { beforeEach, expect, test, vi } from "vitest";
import type { BestMoves, ScoreValue } from "@/bindings/generated";
import type { MoveAnalysis, NormalizedGame, commands } from "@/bindings";
import type { query_games } from "@/utils/db";
import {
    clearPlayerEstimateCache,
    collectPlayerEstimateGames,
    estimatePlayerFromDatabase,
    gameMoves,
    isMovableGame,
    movesFromAnalysis,
} from "../playerEstimate";

const { queryMock, analyzeMock, cancelMock } = vi.hoisted(() => ({
    queryMock: vi.fn<typeof query_games>(),
    analyzeMock: vi.fn<typeof commands.analyzeGame>(),
    cancelMock: vi.fn<typeof commands.cancelAnalysis>(),
}));

vi.mock("@/utils/db", () => ({ query_games: queryMock }));
vi.mock("@/bindings", () => ({
    commands: { analyzeGame: analyzeMock, cancelAnalysis: cancelMock },
}));

const cp = (value: number): ScoreValue => ({ type: "cp", value });

function bestLine(uci: string, value: number, multipv = 1, depth = 18): BestMoves {
    return {
        nodes: 1,
        depth,
        score: { value: cp(value), wdl: null },
        uciMoves: [uci],
        sanMoves: [],
        multipv,
        nps: 1,
    };
}

function positionAnalysis(lines: BestMoves[], book = false): MoveAnalysis {
    return { best: lines, novelty: false, is_sacrifice: false, book };
}

const MOVES = "1. e4 d5 2. exd5 Qxd5 3. Nc3 Nf6";
const UCIS = ["e2e4", "d7d5", "e4d5", "d8d5", "b1c3", "g8f6"];
const SANS = ["e4", "d5", "exd5", "Qxd5", "Nc3", "Nf6"];
const LONG_MOVES =
    "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7";

function fixtureAnalysis(): MoveAnalysis[] {
    return [
        positionAnalysis([bestLine("e2e4", 15), bestLine("d2d4", 10, 2)]),
        positionAnalysis([bestLine("d7d5", -10)]),
        positionAnalysis([bestLine("e4d5", 40), bestLine("b1c3", 25, 2)]),
        positionAnalysis([bestLine("d8d5", 5), bestLine("c7c6", 0, 2)]),
        // The played Nc3 is not reported here: its score comes from the next position.
        positionAnalysis([bestLine("c2c4", 0), bestLine("g1f3", -5, 2)]),
        positionAnalysis([bestLine("g8f6", -20)]),
        positionAnalysis([bestLine("d2d4", 0)]),
    ];
}

function linearAnalysis(ucis: readonly string[]): MoveAnalysis[] {
    return [
        ...ucis.map((uci) => positionAnalysis([bestLine(uci, 0), bestLine("a2a3", -10, 2)])),
        positionAnalysis([bestLine("b1c3", 0)]),
    ];
}

function makeGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id: 1,
        fen: INITIAL_FEN,
        event: "",
        site: "",
        white: "Tester",
        black: "Opponent",
        result: "1-0",
        moves: MOVES,
        time_control: "180+2",
        ...overrides,
    } as NormalizedGame;
}

beforeEach(() => {
    vi.resetAllMocks();
    cancelMock.mockResolvedValue({ status: "ok", data: null });
    clearPlayerEstimateCache();
});

test("parses movetext into tree-compatible UCI moves (castling as king to rook)", () => {
    const parsed = gameMoves(
        "1. e4 { [%clk 0:03:00] } e5 { [%clk 0:03:00] } 2. Nf3 Nc6 3. Bb5 a6 4. O-O",
        INITIAL_FEN,
    );
    expect(parsed?.ucis).toEqual(["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "e1h1"]);
    expect(parsed?.sans).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "O-O"]);
    expect(parsed?.clocks).toEqual([180, 180, null, null, null, null, null]);
    expect(
        gameMoves(
            "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 O-O",
            INITIAL_FEN,
        )?.ucis.at(-1),
    ).toBe("e8h8");
    expect(gameMoves("1. e4 e5 2. Nf6", INITIAL_FEN)).toBeNull();
    expect(gameMoves(MOVES, "not a fen")).toBeNull();
    // Chess960-style castling uses the same king-to-rook representation.
    expect(
        gameMoves("1... O-O", "r1qk1r1b/1pp1p2p/1p1n2p1/5p2/1P3P2/PR1Q3P/3PP1P1/3KNR1B b Kk - 0 10")
            ?.ucis,
    ).toEqual(["d8f8"]);
});

test("matches standard castling against engine lines by SAN", () => {
    const parsed = gameMoves("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7", INITIAL_FEN);
    if (!parsed) throw new Error("fixture failed to parse");
    expect(parsed.ucis[8]).toBe("e1h1");
    const analysis = parsed.ucis.map((uci, index) =>
        positionAnalysis([
            {
                ...bestLine(index === 8 ? "e1g1" : uci, index === 8 ? 10 : index === 9 ? -99 : 0),
                sanMoves: [parsed.sans[index]],
            },
            bestLine("a2a3", -1, 2),
        ]),
    );
    analysis.push(positionAnalysis([bestLine("a2a3", 0)]));
    const white = movesFromAnalysis(parsed.ucis, parsed.sans, analysis, "white", INITIAL_FEN);
    expect(white.find((move) => move.bestUci === "e1g1")?.played).toEqual(cp(10));
});

test("turns engine lines into the player's decisions with phases and captures", () => {
    const white = movesFromAnalysis(UCIS, SANS, fixtureAnalysis(), "white", INITIAL_FEN);
    expect(white).toHaveLength(3);
    expect(white[0]).toMatchObject({
        best: cp(15),
        played: cp(15),
        bestUci: "e2e4",
        runnerUp: cp(10),
        phase: "opening",
    });
    expect(white[0].previousCapture).toBeUndefined();
    expect(white[0].before).toBeTruthy();
    expect(white[2]).toMatchObject({ best: cp(0), played: cp(-20), bestUci: "c2c4" });

    const black = movesFromAnalysis(UCIS, SANS, fixtureAnalysis(), "black", INITIAL_FEN);
    expect(black).toHaveLength(3);
    expect(black[1]).toMatchObject({ best: cp(5), played: cp(5), bestUci: "d8d5" });
    expect(black[1].previousCapture).toBe(parseSquare("d5"));
    expect(black[1].phase).toBe("opening");
});

test("carries clock comments into the decision evidence", () => {
    const moves = movesFromAnalysis(
        UCIS,
        SANS,
        fixtureAnalysis(),
        "white",
        INITIAL_FEN,
        [120, 300, 90, 300, 80, 300],
    );
    expect(moves.map((move) => move.clock)).toEqual([120, 90, 80]);
    expect(
        movesFromAnalysis(UCIS, SANS, fixtureAnalysis(), "white", INITIAL_FEN)[0].clock,
    ).toBeUndefined();
});

test("reads clocks restored from stored game annotations", async () => {
    // Matches the stored PGN format: combined eval/clock comments and variations.
    const moves =
        "1. e4 {[%eval +0.16,17] [%clk 0:02:00] } d5 {[%eval +0.71,16] [%clk 0:02:00] } 2. exd5 {[%eval +0.73,17] [%clk 0:01:30] } ( 2. Nf3 Nc6 ) Qxd5 {[%eval +0.80,17] [%clk 0:01:55] } 3. Nc3 {[%eval +0.25,14] [%clk 0:01:20] } Nf6 {[%eval +0.63,17] [%clk 0:01:50] }";
    queryMock.mockResolvedValue({ data: [makeGame({ moves })], count: 1 });
    analyzeMock.mockResolvedValue({ status: "ok", data: fixtureAnalysis() });
    const games = await collectPlayerEstimateGames({
        sources: [{ file: "db", player: "Tester" }],
        engine: { path: "/engine", settings: [] },
    });
    expect(games[0].moves.map((move) => move.clock)).toEqual([120, 90, 80]);
});

test("skips book positions and rejects analysis that does not match the move list", () => {
    const analysis = fixtureAnalysis();
    analysis[1] = { ...analysis[1], book: true };
    expect(movesFromAnalysis(UCIS, SANS, analysis, "white", INITIAL_FEN)).toHaveLength(2);
    expect(
        movesFromAnalysis(
            [...UCIS, "bad"],
            [...SANS, "bad"],
            fixtureAnalysis(),
            "white",
            INITIAL_FEN,
        ),
    ).toEqual([]);
});

test("keeps only games with a usable time control in the calibration range", () => {
    expect(isMovableGame(makeGame({ time_control: "180+2" }))).toBe(true);
    expect(isMovableGame(makeGame({ time_control: "900+10" }))).toBe(true);
    expect(isMovableGame(makeGame({ time_control: "120+1" }))).toBe(false);
    expect(isMovableGame(makeGame({ time_control: "60" }))).toBe(false);
    expect(isMovableGame(makeGame({ time_control: null }))).toBe(false);
    expect(isMovableGame(makeGame({ moves: "" }))).toBe(false);
});

test("pages until enough eligible games are found and reports progress", async () => {
    const ineligible = Array.from({ length: 99 }, (_, i) =>
        makeGame({ id: 100 + i, time_control: "60" }),
    );
    queryMock.mockImplementation(async (_file, query) => {
        const page = query.options?.page;
        if (page === 1) return { data: [makeGame({ id: 1 }), ...ineligible], count: null };
        if (page === 2) return { data: [makeGame({ id: 2 }), ...ineligible], count: null };
        return { data: [], count: null };
    });
    analyzeMock.mockResolvedValue({ status: "ok", data: fixtureAnalysis() });
    const progress = vi.fn<(done: number, total: number) => void>();

    const games = await collectPlayerEstimateGames({
        sources: [{ file: "db", player: "Tester" }],
        engine: { path: "/engine", settings: [] },
        maxGames: 2,
        onProgress: progress,
    });

    expect(games).toHaveLength(2);
    expect(games.map((game) => game.moves.length)).toEqual([3, 3]);
    expect(games.every((game) => game.color === "white")).toBe(true);
    expect(analyzeMock).toHaveBeenCalledTimes(2);
    expect(analyzeMock.mock.calls[0][0]).toBe("player-estimate-0-1");
    expect(progress).toHaveBeenNthCalledWith(1, 0, 2);
    expect(progress).toHaveBeenLastCalledWith(2, 2);
    expect(queryMock.mock.calls.map(([, query]) => query.options?.page)).toEqual([1, 2]);
});

test("merges games from several databases and keeps the newest", async () => {
    const older = makeGame({ id: 1, date: "2026.11.01", time: "10:00:00" });
    const newer = makeGame({ id: 2, date: "2026.12.01", time: "10:00:00" });
    const newest = makeGame({ id: 3, date: "2026.12.10", time: "10:00:00" });
    queryMock.mockImplementation(async (file) => ({
        data: file === "db-a" ? [older, newest] : [newer],
        count: null,
    }));
    analyzeMock.mockResolvedValue({ status: "ok", data: fixtureAnalysis() });

    const games = await collectPlayerEstimateGames({
        sources: [
            { file: "db-a", player: "Tester" },
            { file: "db-b", player: "Tester" },
        ],
        engine: { path: "/engine", settings: [] },
        maxGames: 2,
    });

    expect(games).toHaveLength(2);
    expect(analyzeMock).toHaveBeenCalledTimes(2);
    expect(analyzeMock.mock.calls.map(([id]) => id)).toEqual([
        "player-estimate-0-3",
        "player-estimate-1-2",
    ]);
    expect(queryMock.mock.calls.map(([file]) => file)).toEqual(["db-a", "db-b"]);
});

test("reuses cached game analysis until the engine configuration changes", async () => {
    queryMock.mockResolvedValue({ data: [makeGame()], count: 1 });
    analyzeMock.mockResolvedValue({ status: "ok", data: fixtureAnalysis() });
    const options = {
        sources: [{ file: "db", player: "Tester" }],
        engine: { path: "/engine", settings: [] as { name: string; value: string }[] },
    };
    await collectPlayerEstimateGames(options);
    await collectPlayerEstimateGames(options);
    expect(analyzeMock).toHaveBeenCalledTimes(1);
    await collectPlayerEstimateGames({
        ...options,
        engine: { path: "/engine", settings: [{ name: "Threads", value: "2" }] },
    });
    expect(analyzeMock).toHaveBeenCalledTimes(2);
});

test("aggregates games where the player had either color", async () => {
    const parsed = gameMoves(LONG_MOVES, INITIAL_FEN);
    if (!parsed) throw new Error("fixture failed to parse");
    const analysis = linearAnalysis(parsed.ucis);
    queryMock.mockResolvedValue({
        data: [
            makeGame({ id: 1, moves: LONG_MOVES }),
            makeGame({ id: 2, moves: LONG_MOVES, white: "Opponent", black: "Tester" }),
        ],
        count: 2,
    });
    analyzeMock.mockResolvedValue({ status: "ok", data: analysis });

    const { profile, games } = await estimatePlayerFromDatabase({
        sources: [{ file: "db", player: "Tester" }],
        engine: { path: "/engine", settings: [] },
        maxGames: 2,
    });

    expect(games).toBe(2);
    expect(profile.games).toBe(2);
    expect(profile.decisions).toBe(20);
    expect(profile.rating).toBeGreaterThan(0);
    expect(profile.interval).not.toBeNull();
    expect(
        profile.phases.opening.decisions +
            profile.phases.middlegame.decisions +
            profile.phases.endgame.decisions,
    ).toBe(profile.decisions);
});

test("skips a game whose analysis fails and keeps estimating", async () => {
    queryMock.mockResolvedValue({ data: [makeGame(), makeGame({ id: 2 })], count: 2 });
    analyzeMock
        .mockResolvedValueOnce({ status: "error", error: "unsupported position" })
        .mockResolvedValueOnce({ status: "ok", data: fixtureAnalysis() });
    const progress = vi.fn<(done: number, total: number) => void>();
    const games = await collectPlayerEstimateGames({
        sources: [{ file: "db", player: "Tester" }],
        engine: { path: "/engine", settings: [] },
        onProgress: progress,
    });
    expect(games).toHaveLength(1);
    expect(analyzeMock).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(2, 2);
});

test("propagates engine failures and stops when aborted", async () => {
    queryMock.mockResolvedValue({ data: [makeGame()], count: 1 });
    analyzeMock.mockResolvedValue({ status: "error", error: "engine failed" });
    await expect(
        estimatePlayerFromDatabase({
            sources: [{ file: "db", player: "Tester" }],
            engine: { path: "/engine", settings: [] },
        }),
    ).rejects.toThrow("engine failed");

    vi.resetAllMocks();
    cancelMock.mockResolvedValue({ status: "ok", data: null });
    const controller = new AbortController();
    controller.abort();
    queryMock.mockResolvedValue({ data: [makeGame()], count: 1 });
    const games = await collectPlayerEstimateGames({
        sources: [{ file: "db", player: "Tester" }],
        engine: { path: "/engine", settings: [] },
        signal: controller.signal,
    });
    expect(games).toEqual([]);
    expect(analyzeMock).not.toHaveBeenCalled();
});
