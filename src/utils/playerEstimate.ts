import { type Color, type Move, isNormal, makeUci, parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import { INITIAL_FEN } from "chessops/fen";
import { parseComment, parsePgn } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { commands, type MoveAnalysis, type NormalizedGame } from "@/bindings";
import { positionFromFen } from "./chessops";
import { query_games } from "./db";
import { getGamePhases, phaseAtPly } from "./phase";
import {
    inferPerformanceProfile,
    type PerformanceGame,
    type PerformanceMove,
    type PerformanceProfile,
} from "./performance";
import { parseClockTimeControl } from "./timeControl";

const ANALYSIS_DEPTH = 12;
const MAX_GAMES = 8;
const PAGE_SIZE = 100;
const PAGE_LIMIT = 5;
const ANALYSIS_CACHE_LIMIT = 16;
// Stay within the calibration tempo range (3+2 to 15+10).
const MIN_SECONDS = 260;
const MAX_SECONDS = 1500;
const analysisCache = new Map<string, MoveAnalysis[]>();

/** Drop cached game analyses. */
export function clearPlayerEstimateCache() {
    analysisCache.clear();
}

export type EstimateEngine = {
    path: string;
    settings: { name: string; value: string }[];
};

export type EstimateSource = {
    file: string;
    player: string;
};

export type CollectEstimateOptions = {
    sources: readonly EstimateSource[];
    engine: EstimateEngine;
    maxGames?: number;
    signal?: AbortSignal;
    analysisIdPrefix?: string;
    onProgress?: (done: number, total: number) => void;
};

/** Parse a game's SAN movetext into tree-compatible UCI moves and the SAN list. */
export function gameMoves(moves: string, fen: string) {
    const pgn = `[FEN "${fen}"]\n[SetUp "1"]\n\n${moves}`;
    const game = parsePgn(pgn)[0];
    const [start] = positionFromFen(fen);
    if (!game || !start) return null;
    const pos = start.clone();
    const ucis: string[] = [];
    const sans: string[] = [];
    const clocks: (number | null)[] = [];
    for (const node of game.moves.mainline()) {
        const san = node.san;
        const move = parseSan(pos, san);
        if (!move) return null;
        // Castling is king-to-rook, matching the move tree's normalized UCI.
        // Standard chess castling is matched against engine lines by SAN below.
        const uci = makeUci(normalizeMove(pos, move));
        ucis.push(uci);
        sans.push(san);
        clocks.push(clockAfterMove(node.comments));
        pos.play(move);
    }
    return { ucis, sans, clocks };
}

/** Clock comments describe the mover's remaining time after the move. */
function clockAfterMove(comments: readonly string[] = []) {
    for (const comment of comments) {
        const clock = parseComment(comment).clock;
        if (clock !== undefined && Number.isFinite(clock)) return clock;
    }
    return null;
}

/** Turn engine lines for every position of a game into one player's decisions. */
export function movesFromAnalysis(
    ucis: readonly string[],
    sans: readonly string[],
    analysis: readonly MoveAnalysis[],
    color: Color,
    fen: string,
    clocks: readonly (number | null)[] = [],
): PerformanceMove[] {
    const [start] = positionFromFen(fen);
    if (!start) return [];
    const positions = [start.clone()];
    const pos = start.clone();
    for (const uci of ucis) {
        const move = parseUci(uci);
        if (!move || !pos.isLegal(move)) break;
        pos.play(move);
        positions.push(pos.clone());
    }
    if (positions.length !== ucis.length + 1) return [];

    const phases = getGamePhases(positions);
    const moves: PerformanceMove[] = [];
    for (let p = 0; p < ucis.length; p++) {
        const mover: Color = p % 2 === 0 ? "white" : "black";
        if (mover !== color) continue;
        const lines = analysis[p]?.best ?? [];
        const bestLine = lines.find((line) => line.multipv === 1 && line.uciMoves.length > 0);
        if (!bestLine) continue;
        const bestUci = bestLine.uciMoves[0];
        const playedLine =
            lines.find((line) => line.uciMoves[0] === ucis[p]) ??
            lines.find(
                (line) =>
                    line.sanMoves[0] !== undefined &&
                    sans[p] !== undefined &&
                    line.sanMoves[0] === sans[p],
            );
        const playedScore = playedLine?.score.value ?? analysis[p + 1]?.best[0]?.score.value;
        if (!playedScore) continue;
        if (analysis[p + 1]?.book) continue;
        const alternative = lines.find(
            (line) =>
                line.multipv === 2 &&
                line.uciMoves.length > 0 &&
                line.uciMoves[0] !== bestUci &&
                line.depth === bestLine.depth,
        );
        const previousMove: Move | undefined = p > 0 ? parseUci(ucis[p - 1]) : undefined;
        const previousCapture =
            p > 0 && sans[p - 1]?.includes("x") && previousMove && isNormal(previousMove)
                ? previousMove.to
                : undefined;
        moves.push({
            best: bestLine.score.value,
            played: playedScore,
            bestUci,
            runnerUp: alternative?.score.value,
            before: positions[p],
            previousCapture,
            phase: phaseAtPly(phases, p + 1),
            clock: clocks[p] ?? undefined,
        });
    }
    return moves;
}

/** Games with a usable clock inside the calibration range. */
export function isMovableGame(game: NormalizedGame) {
    if (!game.moves) return false;
    const clock = parseClockTimeControl(game.time_control ?? "");
    if (!clock) return false;
    const seconds = clock.initial + 40 * clock.increment;
    return seconds >= MIN_SECONDS && seconds <= MAX_SECONDS;
}

type SelectedGame = { game: NormalizedGame; player: string };

async function gamesFromSource(source: EstimateSource, wanted: number) {
    const selected: SelectedGame[] = [];
    for (let page = 1; page <= PAGE_LIMIT && selected.length < wanted; page++) {
        const { data } = await query_games(source.file, {
            player1: source.player,
            sides: "Any",
            options: {
                skipCount: true,
                page,
                pageSize: PAGE_SIZE,
                sort: "date",
                direction: "desc",
            },
        });
        for (const game of data) {
            if (isMovableGame(game)) selected.push({ game, player: source.player });
            if (selected.length >= wanted) break;
        }
        if (data.length < PAGE_SIZE) break;
    }
    return selected;
}

async function selectGames(options: CollectEstimateOptions) {
    const wanted = options.maxGames ?? MAX_GAMES;
    const lists = await Promise.all(
        options.sources.map((source) => gamesFromSource(source, wanted)),
    );
    const selected = lists.flat();
    // Merge databases by recency so the newest games win regardless of source.
    const stamp = ({ game }: SelectedGame) => `${game.date ?? ""} ${game.time ?? ""}`;
    selected.sort((a, b) => stamp(b).localeCompare(stamp(a)));
    return selected.slice(0, wanted);
}

/** Fetch a player's recent games from a database, analyze them, and turn them into observations. */
export async function collectPlayerEstimateGames(
    options: CollectEstimateOptions,
): Promise<PerformanceGame[]> {
    const candidates = await selectGames(options);
    if (candidates.length > 0) options.onProgress?.(0, candidates.length);
    const result: PerformanceGame[] = [];
    let firstError: string | null = null;
    for (let i = 0; i < candidates.length; i++) {
        if (options.signal?.aborted) break;
        const { game, player } = candidates[i];
        const [start] = positionFromFen(game.fen || INITIAL_FEN);
        const fen = start ? game.fen || INITIAL_FEN : INITIAL_FEN;
        const parsed = gameMoves(game.moves, fen);
        if (!parsed) {
            options.onProgress?.(i + 1, candidates.length);
            continue;
        }
        const id = `${options.analysisIdPrefix ?? "player-estimate"}-${i}-${game.id}`;
        const cacheKey = JSON.stringify([
            game.id,
            fen,
            parsed.ucis,
            options.engine.path,
            options.engine.settings,
            ANALYSIS_DEPTH,
        ]);
        let analysis = analysisCache.get(cacheKey);
        if (!analysis) {
            const cancel = () => {
                void commands.cancelAnalysis(id);
            };
            options.signal?.addEventListener("abort", cancel);
            try {
                const response = await commands.analyzeGame(
                    id,
                    options.engine.path,
                    { t: "Depth", c: ANALYSIS_DEPTH },
                    {
                        annotateNovelties: false,
                        fen,
                        moves: parsed.ucis,
                        referenceDb: null,
                        reversed: false,
                    },
                    options.engine.settings,
                );
                if (response.status === "error") {
                    if (options.signal?.aborted) break;
                    // One unsupported or malformed game should not invalidate
                    // the whole estimate; skip it and keep analyzing.
                    firstError ??= response.error;
                    options.onProgress?.(i + 1, candidates.length);
                    continue;
                }
                analysis = response.data;
            } finally {
                options.signal?.removeEventListener("abort", cancel);
            }
            analysisCache.set(cacheKey, analysis);
            if (analysisCache.size > ANALYSIS_CACHE_LIMIT) {
                const oldest = analysisCache.keys().next().value;
                if (oldest !== undefined) analysisCache.delete(oldest);
            }
        }
        const color: Color = game.white === player ? "white" : "black";
        const moves = movesFromAnalysis(
            parsed.ucis,
            parsed.sans,
            analysis,
            color,
            fen,
            parsed.clocks,
        );
        if (moves.length > 0) {
            result.push({ moves, color, timeControl: game.time_control });
        }
        options.onProgress?.(i + 1, candidates.length);
    }
    if (result.length === 0 && firstError !== null) throw new Error(firstError);
    return result;
}

export async function estimatePlayerFromDatabase(options: CollectEstimateOptions): Promise<{
    profile: PerformanceProfile;
    games: number;
}> {
    const games = await collectPlayerEstimateGames(options);
    return { profile: inferPerformanceProfile(games), games: games.length };
}
