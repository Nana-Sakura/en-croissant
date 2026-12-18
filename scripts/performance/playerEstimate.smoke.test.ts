import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Chess, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { expect, test, vi } from "vitest";
import type { BestMoves, commands, MoveAnalysis, NormalizedGame, ScoreValue } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { inferPerformanceProfile } from "@/utils/performance";
import type { query_games } from "@/utils/db";
import { collectPlayerEstimateGames } from "@/utils/playerEstimate";

// Uses the app's installed Stockfish when present. The test is skipped elsewhere.
const enginePath =
    process.env.STOCKFISH_PATH ??
    join(
        homedir(),
        "Library/Application Support/org.encroissant.app/engines/stockfish/stockfish-macos-universal",
    );
const hasEngine = existsSync(enginePath);

const { analyzeMock, cancelMock } = vi.hoisted(() => ({
    analyzeMock: vi.fn<typeof commands.analyzeGame>(),
    cancelMock: vi.fn<typeof commands.cancelAnalysis>(),
}));

vi.mock("@/bindings", () => ({
    commands: { analyzeGame: analyzeMock, cancelAnalysis: cancelMock },
}));
vi.mock("@/utils/db", () => ({
    query_games: vi.fn<typeof query_games>(async () => ({
        data: [
            {
                id: 1,
                fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                event: "",
                site: "",
                white: "Tester",
                black: "Opponent",
                result: "1-0",
                moves: "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6",
                time_control: "180+2",
            } satisfies NormalizedGame,
        ],
        count: 1,
    })),
}));

function parseInfo(line: string, flip: boolean): { multipv: number; best: BestMoves } | null {
    const depth = / depth (\d+)/.exec(line);
    const multipv = / multipv (\d+)/.exec(line);
    const score = / score (cp|mate) (-?\d+)/.exec(line);
    const pv = / pv (.+)$/.exec(line);
    if (!depth || !multipv || !score || !pv) return null;
    const raw = Number(score[2]) * (flip ? -1 : 1);
    const value: ScoreValue =
        score[1] === "mate" ? { type: "mate", value: raw } : { type: "cp", value: raw };
    const index = Number(multipv[1]);
    return {
        multipv: index,
        best: {
            nodes: 0,
            depth: Number(depth[1]),
            score: { value, wdl: null },
            uciMoves: pv[1].trim().split(/\s+/),
            sanMoves: [],
            multipv: index,
            nps: 0,
        },
    };
}

function engineLines(position: Chess): Promise<BestMoves[]> {
    return new Promise((resolve, reject) => {
        const proc = spawn(enginePath, []);
        const lines = new Map<number, BestMoves>();
        let buffer = "";
        let started = false;
        const timer = setTimeout(() => {
            proc.kill();
            reject(new Error("Stockfish timed out"));
        }, 30_000);
        proc.stdout.on("data", (chunk: Buffer) => {
            buffer += chunk.toString();
            let index = buffer.indexOf("\n");
            while (index >= 0) {
                const line = buffer.slice(0, index).trim();
                buffer = buffer.slice(index + 1);
                if (line === "readyok" && !started) {
                    started = true;
                    proc.stdin.write(`position fen ${makeFen(position.toSetup())}\n`);
                    proc.stdin.write("go depth 8\n");
                } else if (line.startsWith("info ") && line.includes(" pv ")) {
                    const parsed = parseInfo(line, position.turn === "black");
                    if (parsed) lines.set(parsed.multipv, parsed.best);
                } else if (line.startsWith("bestmove")) {
                    clearTimeout(timer);
                    proc.stdin.write("quit\n");
                    resolve([...lines.entries()].sort(([a], [b]) => a - b).map(([, line]) => line));
                }
                index = buffer.indexOf("\n");
            }
        });
        proc.on("error", reject);
        proc.stdin.write("uci\nsetoption name MultiPV value 3\nisready\n");
    });
}

async function analyzeWithEngine(options: { fen: string; moves: readonly string[] }) {
    const [start] = positionFromFen(options.fen);
    if (!start) throw new Error("Invalid FEN");
    const positions: Chess[] = [start];
    const position = start.clone();
    for (const uci of options.moves) {
        const move = parseUci(uci);
        if (!move || !position.isLegal(move)) throw new Error(`Illegal move ${uci}`);
        position.play(move);
        positions.push(position.clone());
    }
    const analysis: MoveAnalysis[] = [];
    for (const current of positions) {
        const best = current.isEnd() ? [] : await engineLines(current);
        analysis.push({ best, novelty: false, is_sacrifice: false, book: false });
    }
    return analysis;
}

test.skipIf(!hasEngine)(
    "collects real Stockfish lines into a player estimate",
    async () => {
        analyzeMock.mockImplementation(async (_id, _engine, _goMode, options) => ({
            status: "ok",
            data: await analyzeWithEngine(options),
        }));

        const games = await collectPlayerEstimateGames({
            sources: [{ file: "db", player: "Tester" }],
            engine: { path: enginePath, settings: [] },
            maxGames: 1,
        });

        expect(games).toHaveLength(1);
        expect(games[0].color).toBe("white");
        expect(games[0].moves).toHaveLength(3);
        for (const move of games[0].moves) {
            expect(move.bestUci).toBeDefined();
            expect(move.played.type).toBe("cp");
            expect(move.before).toBeTruthy();
        }
        const profile = inferPerformanceProfile(games);
        expect(profile.games).toBe(1);
        expect(profile.decisions).toBe(3);
    },
    30_000,
);
