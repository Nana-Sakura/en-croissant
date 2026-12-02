import { Chess } from "chessops/chess";
import { makeUci } from "chessops/util";
import { parseSan } from "chessops/san";
import { INITIAL_FEN } from "chessops/fen";
import { emptyHeaders, parseComment, parsePgn } from "chessops/pgn";
import { isNormal, type Move } from "chessops/types";
import type { NormalizedGame, TrainingCandidateKind, TrainingGameInput } from "@/bindings";
import { query_games } from "./db";
import { getGamePhases, phaseAtPly } from "./phase";
import { getTimeControl, parseClockTimeControl } from "./timeControl";

export const TRAINING_GAME_LIMIT = 100;
const PAGE_SIZE = 100;
const REVIEW_LIMIT = 20;
const QUICK_MOVE_MAX_SECONDS = 10;
const SUPPLEMENT_MIN_PLY_GAP = 4;
const PRIMARY_SAMPLES_PER_GAME = 3;

export interface TrainingSource {
    file: string;
    player: string;
}

export type TrainingSpeed = "rapid" | "blitz" | "classical" | "bullet" | "ultra_bullet";

interface ReviewMove {
    ply: number;
    san: string;
    elapsed: number;
    estimated: boolean;
    clockBefore?: number;
}

interface ReviewDecision {
    ply: number;
    san: string;
    timing?: ReviewMove;
}

interface ReviewGame {
    game: NormalizedGame;
    database: string;
    color: "white" | "black";
    totalMoves: number;
    timedMoves: number;
    identity: string;
    longestMove?: ReviewMove;
    mainline: string[];
    decisions: ReviewDecision[];
    initial: number;
}

export type ReviewEntry = Pick<ReviewGame, "game" | "database" | "color" | "identity"> & {
    move: ReviewDecision;
};

export function formatMoveNumber(ply: number) {
    return `${Math.ceil(ply / 2)}${ply % 2 === 1 ? "." : "..."}`;
}

export type TrainingStyle = Record<
    "check" | "capture" | "queenTrade",
    { played: number; available: number }
>;

function legalCapture(pos: Chess, move: Move) {
    return (
        isNormal(move) &&
        (pos.board[pos.turn === "white" ? "black" : "white"].has(move.to) ||
            (pos.board.pawn.has(move.from) && move.to === pos.epSquare))
    );
}

function recordTrainingStyle(style: TrainingStyle, before: Chess, after: Chess, played: Move) {
    if (!isNormal(played) || before.isCheck()) return;
    const opponent = before.turn === "white" ? "black" : "white";
    const opposingQueens = before.board.pieces(opponent, "queen");
    const playedCheck = after.isCheck();
    const playedCapture = legalCapture(before, played);
    let check = playedCheck;
    let capture = playedCapture;
    let queenTrade = false;
    let playedQueenTrade = false;

    for (const [from, dests] of before.allDests()) {
        if (!capture && dests.intersects(before.board[opponent])) capture = true;
        if (
            !capture &&
            before.board.pawn.has(from) &&
            before.epSquare !== undefined &&
            dests.has(before.epSquare)
        ) {
            capture = true;
        }
        if (before.board.queen.has(from)) {
            for (const to of dests.intersect(opposingQueens)) {
                const next = before.clone();
                next.play({ from, to });
                const recaptures = [...next.allDests().values()].some((targets) => targets.has(to));
                queenTrade ||= recaptures;
                playedQueenTrade ||= recaptures && played.from === from && played.to === to;
            }
        }
        if (check) continue;
        for (const to of dests) {
            const promotes = before.board.pawn.has(from) && (to < 8 || to >= 56);
            const roles = promotes ? (["queen", "knight"] as const) : [undefined];
            check = roles.some((promotion) => {
                const next = before.clone();
                next.play({ from, to, promotion });
                return next.isCheck();
            });
            if (check) break;
        }
    }
    style.check.available += Number(check);
    style.check.played += Number(playedCheck);
    style.capture.available += Number(capture);
    style.capture.played += Number(playedCapture);
    style.queenTrade.available += Number(queenTrade);
    style.queenTrade.played += Number(playedQueenTrade);
}

function getGameSite(site: string) {
    const normalized = site.trim().toLowerCase();
    let url: URL | undefined;
    if (/^https?:\/\//.test(normalized)) {
        try {
            url = new URL(site);
        } catch {
            // An invalid Site tag is still usable as plain text.
        }
    }
    const host = url?.hostname.toLowerCase().replace(/^www\./, "") ?? normalized;
    return {
        website:
            host === "chess.com"
                ? "Chess.com"
                : host === "lichess.org" || host === "lichess"
                  ? "Lichess"
                  : null,
        url,
    };
}

export function reviewTrainingGame(
    game: NormalizedGame,
    source: TrainingSource,
    speed: TrainingSpeed,
): ReviewGame | undefined {
    const control = game.time_control ?? "";
    const { website, url } = getGameSite(game.site);
    const clockControl = parseClockTimeControl(control);
    if (
        !clockControl ||
        getTimeControl(website, control) !== speed ||
        game.result === "*" ||
        game.fen.trim().replace(/\s+/g, " ") !== INITIAL_FEN
    ) {
        return undefined;
    }

    const player = source.player.toLowerCase();
    const white = game.white.toLowerCase();
    const black = game.black.toLowerCase();
    if ((white === player) === (black === player)) return undefined;
    const color = white === player ? "white" : "black";
    const pgn = parsePgn(game.moves, emptyHeaders)[0];
    if (!pgn) return undefined;

    const { initial, increment } = clockControl;
    let previousClock: number | undefined = initial;
    let totalMoves = 0;
    let timedMoves = 0;
    let longestMove: ReviewMove | undefined;
    const mainline = Array.from(pgn.moves.mainline());
    const decisions: ReviewDecision[] = [];

    for (const [index, move] of mainline.entries()) {
        if (index % 2 !== (color === "white" ? 0 : 1)) continue;
        totalMoves++;
        const decision: ReviewDecision = { ply: index + 1, san: move.san };
        decisions.push(decision);
        const clockBefore = previousClock;
        let clock: number | undefined;
        let elapsed: number | undefined;
        for (const comment of move.comments ?? []) {
            const annotation = parseComment(comment);
            clock = annotation.clock ?? clock;
            elapsed = annotation.emt ?? elapsed;
        }
        const estimated = elapsed === undefined;
        if (estimated && previousClock !== undefined && clock !== undefined) {
            const difference = previousClock + increment - clock;
            // A larger increase or a clock below the awarded increment is not a reliable sample.
            if (difference >= -0.001 && difference <= previousClock + 0.001) {
                elapsed = Math.max(0, difference);
            }
        }
        previousClock =
            clock !== undefined && Number.isFinite(clock) && clock >= 0 ? clock : undefined;
        if (elapsed === undefined || !Number.isFinite(elapsed) || elapsed < 0) continue;
        timedMoves++;
        decision.timing = { ...decision, elapsed, estimated, clockBefore };
        if (elapsed > (longestMove?.elapsed ?? 0)) longestMove = decision.timing;
    }
    if (!totalMoves) return undefined;

    const lichessGameId =
        website === "Lichess" &&
        url?.pathname.match(/^\/([a-z\d]{8})(?:[a-z\d]{4})?(?:\/(?:white|black))?\/?$/i)?.[1];
    const chessComGameId =
        website === "Chess.com" &&
        url?.pathname.match(/^\/(?:game\/live|live\/game)\/(\d+)\/?$/)?.[1];
    let identity = JSON.stringify([source.file, game.id]);
    if (lichessGameId || chessComGameId) {
        identity = JSON.stringify([website, lichessGameId || chessComGameId]);
    } else if (game.date && game.time) {
        const moves = mainline.map(({ san }) => san).join(" ");
        identity = JSON.stringify([
            website ?? game.site,
            game.date,
            game.time,
            white,
            black,
            game.result,
            moves,
        ]);
    }

    return {
        game,
        database: source.file,
        color,
        totalMoves,
        timedMoves,
        identity,
        longestMove,
        mainline: mainline.map(({ san }) => san),
        decisions,
        initial,
    };
}

export function isQuickTrainingMove(
    timing: ReviewMove | undefined,
    initial: number,
): timing is ReviewMove & { clockBefore: number } {
    return (
        timing?.clockBefore !== undefined &&
        timing.elapsed <= QUICK_MOVE_MAX_SECONDS &&
        timing.clockBefore >= Math.max(30, initial * 0.2)
    );
}

export type TrainingTimingGroup = "longThink" | "quick" | "ordinary" | "untimed";

export function trainingTimingGroup(
    timing: ReviewMove | undefined,
    initial: number,
): TrainingTimingGroup {
    if (!timing) return "untimed";
    if (isQuickTrainingMove(timing, initial)) return "quick";
    if (timing.elapsed > QUICK_MOVE_MAX_SECONDS && timing.elapsed >= initial * 0.025) {
        return "longThink";
    }
    return "ordinary";
}

export function sampleTrainingGame(review: ReviewGame) {
    const pos = Chess.default();
    const moves: string[] = [];
    const boards = [pos.clone()];
    const played: Move[] = [];
    const nonForced = new Set<number>();
    for (const [index, san] of review.mainline.entries()) {
        const move = parseSan(pos, san);
        if (!move || pos.isEnd()) return undefined;
        if (pos.turn === review.color && isNormal(move)) {
            // A legal promotion always comes with multiple promotion choices.
            const ctx = pos.ctx();
            const alternatives = [...pos.board[pos.turn]].some((from) => {
                const dests = pos.dests(from, ctx);
                return from === move.from ? dests.size() > 1 : dests.nonEmpty();
            });
            if (move.promotion || alternatives) nonForced.add(index + 1);
        }
        moves.push(makeUci(move));
        played.push(move);
        pos.play(move);
        boards.push(pos.clone());
    }

    const decisions = review.decisions.filter(({ ply }) => nonForced.has(ply));
    const phases = getGamePhases(boards);
    const style: TrainingStyle = {
        check: { available: 0, played: 0 },
        capture: { available: 0, played: 0 },
        queenTrade: { available: 0, played: 0 },
    };
    for (const { ply } of decisions) {
        if (phaseAtPly(phases, ply - 1) === "middlegame") {
            recordTrainingStyle(style, boards[ply - 1], boards[ply], played[ply - 1]);
        }
    }
    const postOpening = decisions.filter(({ ply }) => ply > 8);
    const long = decisions.reduce<ReviewDecision | undefined>((best, decision) => {
        const { timing } = decision;
        if (
            timing &&
            trainingTimingGroup(timing, review.initial) === "longThink" &&
            timing.elapsed > (best?.timing?.elapsed ?? 0)
        ) {
            return decision;
        }
        return best;
    }, undefined);
    const quick = postOpening.reduce<ReviewDecision | undefined>((best, decision) => {
        const time = decision.timing;
        if (!isQuickTrainingMove(time, review.initial)) return best;
        return time.elapsed <= (best?.timing?.elapsed ?? Infinity) ? decision : best;
    }, undefined);
    const remaining = decisions.filter((move) => move !== long && move !== quick);
    const later = remaining.filter(({ ply }) => ply > 8);
    // Keep each game's sampling bucket stable when other games are imported or filtered out.
    let hash = 2166136261;
    for (const ch of review.identity) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619);
    const bucket = (hash >>> 0) % 3;
    // Give endgames a regular share of the existing general sample slots.
    const endgame = remaining.filter(({ ply }) => phaseAtPly(phases, ply) === "endgame");
    const pool = bucket === 2 && endgame.length ? endgame : later.length ? later : remaining;
    const ordinary = pool[Math.floor((pool.length * (bucket + 0.5)) / 3)];
    const samples: [TrainingCandidateKind, ReviewDecision | undefined][] = [
        ["longThink", long],
        ["quick", quick],
        ["ordinary", ordinary],
    ];
    const candidates = samples.flatMap(([kind, move]) => (move ? [{ ply: move.ply, kind }] : []));
    if (!candidates.length) return undefined;

    if (candidates.length === PRIMARY_SAMPLES_PER_GAME) {
        // Widen coverage with one post-opening position away from the primary picks.
        let extraQuick: ReviewMove | undefined;
        let extraOrdinary: ReviewDecision | undefined;
        let greatestGap = SUPPLEMENT_MIN_PLY_GAP - 1;
        for (const decision of postOpening) {
            const gap = Math.min(...candidates.map(({ ply }) => Math.abs(ply - decision.ply)));
            if (gap < SUPPLEMENT_MIN_PLY_GAP) continue;
            const { timing } = decision;
            if (
                isQuickTrainingMove(timing, review.initial) &&
                timing.elapsed <= (extraQuick?.elapsed ?? Infinity)
            ) {
                extraQuick = timing;
            }
            if (gap > greatestGap) {
                greatestGap = gap;
                extraOrdinary = decision;
            }
        }
        if (extraQuick) candidates.push({ ply: extraQuick.ply, kind: "quick" });
        else if (extraOrdinary) candidates.push({ ply: extraOrdinary.ply, kind: "ordinary" });
    }

    const input: TrainingGameInput = { moves, candidates };
    return { input, review, phases, style, nonForced, preferBookDeparture: bucket === 0 };
}

export type TrainingSample = NonNullable<ReturnType<typeof sampleTrainingGame>>;

export function preferOpeningDeparture(
    sample: TrainingSample,
    ply: number | null | undefined,
): TrainingSample {
    if (ply == null || !sample.nonForced.has(ply)) return sample;
    if ((ply % 2 === 1) !== (sample.review.color === "white")) return sample;
    const candidates = [...sample.input.candidates];
    const existing = candidates.findIndex((candidate) => candidate.ply === ply);
    if (existing >= 0 && existing < PRIMARY_SAMPLES_PER_GAME) return sample;
    const index = candidates.findIndex((candidate) => candidate.kind === "ordinary");
    const departure = { ply, kind: "ordinary" } as const;
    if (index === -1) candidates.push(departure);
    else {
        // Reserve the primary opening slot even when the departure was picked as the supplement.
        if (existing >= PRIMARY_SAMPLES_PER_GAME) candidates[existing] = candidates[index];
        candidates[index] = departure;
    }
    return { ...sample, input: { ...sample.input, candidates } };
}

export function trainingStartDate(days: number, today = new Date()) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - days + 1);
    return date.toISOString().slice(0, 10).replaceAll("-", ".");
}

async function loadSource(source: TrainingSource, speed: TrainingSpeed, from: string) {
    const games = new Map<string, ReviewGame>();
    for (let page = 1; games.size < TRAINING_GAME_LIMIT; page++) {
        const { data } = await query_games(source.file, {
            player1: source.player,
            sides: "Any",
            start_date: from,
            options: {
                page,
                pageSize: PAGE_SIZE,
                sort: "date",
                direction: "desc",
                skipCount: true,
            },
        });
        for (const game of data) {
            const review = reviewTrainingGame(game, source, speed);
            if (!review) continue;
            const existing = games.get(review.identity);
            if (!existing || review.timedMoves > existing.timedMoves)
                games.set(review.identity, review);
        }
        if (data.length < PAGE_SIZE) break;
    }
    return [...games.values()];
}

function gameTimestamp(game: NormalizedGame) {
    return `${game.date ?? ""} ${game.time ?? ""}`;
}

export async function loadTrainingReview(
    sources: TrainingSource[],
    speed: TrainingSpeed,
    from: string,
) {
    const results = await Promise.allSettled(
        sources.map((source) => loadSource(source, speed, from)),
    );
    const unique = new Map<string, ReviewGame>();
    let failedSources = 0;
    for (const result of results) {
        if (result.status === "rejected") {
            failedSources++;
            continue;
        }
        for (const review of result.value) {
            const existing = unique.get(review.identity);
            if (!existing || review.timedMoves > existing.timedMoves)
                unique.set(review.identity, review);
        }
    }
    const games = [...unique.values()]
        .sort((a, b) => gameTimestamp(b.game).localeCompare(gameTimestamp(a.game)))
        .slice(0, TRAINING_GAME_LIMIT);
    const moves = games
        .flatMap(({ longestMove, game, database, color, identity }) =>
            longestMove ? [{ game, database, color, identity, move: longestMove }] : [],
        )
        .sort((a, b) => b.move.elapsed - a.move.elapsed)
        .slice(0, REVIEW_LIMIT);
    return {
        games: games.length,
        gamesWithTime: games.filter((game) => game.timedMoves > 0).length,
        totalMoves: games.reduce((sum, game) => sum + game.totalMoves, 0),
        timedMoves: games.reduce((sum, game) => sum + game.timedMoves, 0),
        failedSources,
        moves,
        samples: games.flatMap((review) => sampleTrainingGame(review) ?? []),
    };
}
