import { Chess } from "chessops/chess";
import { makeUci } from "chessops/util";
import { parseSan } from "chessops/san";
import { INITIAL_FEN } from "chessops/fen";
import { emptyHeaders, parseComment, parsePgn } from "chessops/pgn";
import { isNormal, type Move } from "chessops/types";
import type {
    NormalizedGame,
    TrainingCandidate,
    TrainingGameInput,
    TrainingScreenedMove,
} from "@/bindings";
import { offersMaterial } from "./classification";
import { query_games } from "./db";
import { getGamePhases, phaseAtPly } from "./phase";
import { getTimeControl, parseClockTimeControl } from "./timeControl";

import {
    createTimingWindow,
    pressureLimit,
    type TimingWindow,
    trainingTimingGroup,
} from "./trainingTiming";

export { trainingTimingGroup, type TrainingTimingGroup } from "./trainingTiming";

export const TRAINING_GAME_LIMIT = 100;
const PAGE_SIZE = 100;
const REVIEW_LIMIT = 20;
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
    window?: TimingWindow;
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
    increment: number;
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
        increment,
    };
}

function trainingCandidate(move: ReviewDecision, initial: number): TrainingCandidate {
    const group = trainingTimingGroup(move.timing, initial);
    // The engine uses the same loss threshold for ordinary and pressured moves.
    return { ply: move.ply, kind: group === "quick" || group === "longThink" ? group : "ordinary" };
}

// Estimate what the opponent *could* do on the reply, regardless of what they
// actually played. Only the supplemental search is selected using these signals.
function tacticalMoveRisk(
    before: Chess,
    after: Chess,
    uci: string,
    recapture: boolean,
    middle: boolean,
) {
    let check = false;
    let checkingCapture = false;
    let mate = false;
    for (const [from, dests] of after.allDests()) {
        for (const to of dests) {
            const promotes = after.board.pawn.has(from) && (to < 8 || to >= 56);
            const roles = promotes ? (["queen", "rook", "bishop", "knight"] as const) : [undefined];
            for (const promotion of roles) {
                const reply = after.clone();
                reply.play({ from, to, promotion });
                if (!reply.isCheck()) continue;
                check = true;
                checkingCapture ||= legalCapture(after, { from, to, promotion });
                mate ||= reply.isCheckmate();
            }
        }
    }
    const choices = [...before.allDests().values()].reduce((n, dests) => n + dests.size(), 0);
    const offered = offersMaterial(before, [uci], 200);
    return { mate, offered, checkingCapture, recapture, check, middle, choices };
}

type Supplement = { move: TrainingCandidate; risk?: ReturnType<typeof tacticalMoveRisk> };

function withSupplement(
    primary: TrainingCandidate[],
    options: Supplement[],
    departure?: number | null,
): TrainingCandidate[] {
    if (primary.length !== PRIMARY_SAMPLES_PER_GAME) return primary;
    const gap = (ply: number) => Math.min(...primary.map((p) => Math.abs(p.ply - ply)));
    const eligible = options.filter(({ move }) => gap(move.ply) >= SUPPLEMENT_MIN_PLY_GAP);
    // Forced mate threats take precedence even in book. Otherwise prefer a
    // quick or time-pressured decision outside theory with concrete tactics.
    eligible.sort(({ move: a, risk: x }, { move: b, risk: y }) => {
        if (!x || !y) return Number(!!y) - Number(!!x) || gap(b.ply) - gap(a.ply);
        return (
            Number(y.mate) - Number(x.mate) ||
            (departure ? Number(b.ply >= departure) - Number(a.ply >= departure) : 0) ||
            Number(y.offered) - Number(x.offered) ||
            Number(y.checkingCapture) - Number(x.checkingCapture) ||
            Number(x.recapture) - Number(y.recapture) ||
            Number(y.check) - Number(x.check) ||
            Number(y.middle) - Number(x.middle) ||
            y.choices - x.choices ||
            b.ply - a.ply
        );
    });
    return eligible.length ? [...primary, eligible[0].move] : primary;
}

export function sampleTrainingGame(raw: ReviewGame) {
    const pos = Chess.default();
    const moves: string[] = [];
    const boards = [pos.clone()];
    const played: Move[] = [];
    const nonForced = new Set<number>();
    for (const [index, san] of raw.mainline.entries()) {
        const move = parseSan(pos, san);
        if (!move || pos.isEnd()) return undefined;
        if (pos.turn === raw.color && isNormal(move)) {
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

    const nextWindow = createTimingWindow(raw.initial, raw.increment);
    const review = {
        ...raw,
        decisions: raw.decisions.map((decision) => {
            const { ply, timing } = decision;
            if (!timing || !nonForced.has(ply)) return decision;
            const previous = played[ply - 2];
            const captured = previous && legalCapture(boards[ply - 2], previous);
            const window = nextWindow(timing, boards[ply - 1], captured ? previous.to : undefined);
            return { ...decision, timing: { ...timing, window } };
        }),
    };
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
    let quickestRatio = Infinity;
    const quick = postOpening.reduce<ReviewDecision | undefined>((best, decision) => {
        const time = decision.timing;
        const limit = time?.window?.quick;
        if (!time || !limit || trainingTimingGroup(time, review.initial) !== "quick") return best;
        const ratio = time.elapsed / limit;
        if (ratio > quickestRatio) return best;
        quickestRatio = ratio;
        return decision;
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
    const primary = [long, quick, ordinary].flatMap((move) =>
        move ? [trainingCandidate(move, review.initial)] : [],
    );
    if (!primary.length) return undefined;
    // When one timing group is absent, keep a neutral, well-separated decision
    // in its slot. Leave the general pick last for a possible opening override.
    if (primary.length === 2 && ordinary) {
        let widest = SUPPLEMENT_MIN_PLY_GAP - 1;
        let spare: ReviewDecision | undefined;
        for (const move of later) {
            const gap = Math.min(...primary.map((p) => Math.abs(p.ply - move.ply)));
            if (gap > widest) {
                spare = move;
                widest = gap;
            }
        }
        if (spare) primary.splice(1, 0, trainingCandidate(spare, review.initial));
    }

    const supplements: Supplement[] = [];
    if (primary.length === PRIMARY_SAMPLES_PER_GAME) {
        for (const decision of postOpening) {
            const { ply } = decision;
            // Only the general sample can be replaced by the opening departure.
            if (primary.slice(0, 2).some((p) => Math.abs(p.ply - ply) < SUPPLEMENT_MIN_PLY_GAP))
                continue;
            const move = trainingCandidate(decision, review.initial);
            const recapture =
                played[ply - 1].to === played[ply - 2].to &&
                legalCapture(boards[ply - 2], played[ply - 2]) &&
                legalCapture(boards[ply - 1], played[ply - 1]);
            const risk =
                move.kind === "quick" ||
                trainingTimingGroup(decision.timing, review.initial) === "pressure"
                    ? tacticalMoveRisk(
                          boards[ply - 1],
                          boards[ply],
                          moves[ply - 1],
                          recapture,
                          phaseAtPly(phases, ply) === "middlegame",
                      )
                    : undefined;
            supplements.push({ move, risk });
        }
    }
    const input: TrainingGameInput = { moves, candidates: withSupplement(primary, supplements) };
    return {
        input,
        review,
        phases,
        style,
        nonForced,
        supplements,
        generalPly: ordinary?.ply,
        longThink: long?.timing,
        preferBookDeparture: bucket === 0,
    };
}

export type TrainingSample = NonNullable<ReturnType<typeof sampleTrainingGame>>;

// Use the full clock trace, independently of what the engine happened to sample.
// Count forced moves in a streak, but exclude them from decision statistics.
export function summarizeClockPressure(samples: TrainingSample[]) {
    const starts: number[] = [];
    let games = 0;
    let moves = 0;
    let pressured = 0;
    let example: ReviewEntry | undefined;
    for (const { review, nonForced } of samples) {
        const { decisions, initial, increment, game, database, identity, color } = review;
        const limit = pressureLimit(initial, increment);
        let streak = 0;
        let first: number | undefined;
        const previousMoves = moves;
        for (const [index, decision] of decisions.entries()) {
            const clock = decision.timing?.clockBefore;
            if (clock === undefined) {
                streak = 0;
                continue;
            }
            const low = clock <= limit;
            if (nonForced.has(decision.ply)) {
                moves++;
                if (low) pressured++;
            }
            streak = low ? streak + 1 : 0;
            if (streak === 3 && first === undefined) first = index - 2;
        }
        if (moves === previousMoves) continue;
        games++;
        if (first === undefined) continue;
        starts.push(Math.ceil(decisions[first].ply / 2));
        if (!example) {
            const before = decisions.slice(Math.max(0, first - 5), first);
            const [move] = before
                .filter((m) => nonForced.has(m.ply) && m.timing?.elapsed)
                .sort((a, b) => (b.timing?.elapsed ?? 0) - (a.timing?.elapsed ?? 0));
            if (move) example = { game, database, identity, color, move };
        }
    }
    if (!pressured) return undefined;
    starts.sort((a, b) => a - b);
    const middle = Math.floor(starts.length / 2);
    const median = starts.length ? (starts[middle] + starts[starts.length - 1 - middle]) / 2 : null;
    return { games, moves, pressured, sustained: starts.length, median, example };
}

export function preferOpeningDeparture(
    sample: TrainingSample,
    ply: number | null | undefined,
    prefer = true,
): TrainingSample {
    if (ply == null) return sample;
    const primary = sample.input.candidates.slice(0, PRIMARY_SAMPLES_PER_GAME);
    let generalPly = sample.generalPly;
    const departure =
        prefer && sample.nonForced.has(ply)
            ? sample.review.decisions.find((decision) => decision.ply === ply)
            : undefined;
    if (departure && !primary.some((c) => c.ply === ply)) {
        const index = primary.findIndex((candidate) => candidate.ply === generalPly);
        const move = trainingCandidate(departure, sample.review.initial);
        if (index === -1) primary.push(move);
        else primary[index] = move;
        generalPly = ply;
    }
    // Re-check spacing against the actual opening pick, including when the
    // opponent left theory and the general sample is unchanged.
    const candidates = withSupplement(primary, sample.supplements, ply);
    const previous = sample.input.candidates;
    if (
        previous.length === candidates.length &&
        candidates.every((c, i) => c.ply === previous[i].ply)
    )
        return sample;
    return { ...sample, generalPly, input: { ...sample.input, candidates } };
}

export function isSupplemental(sample: TrainingSample, ply: number) {
    return sample.input.candidates[PRIMARY_SAMPLES_PER_GAME]?.ply === ply;
}

/** Keep deliberately risky supplemental searches out of the player's rates. */
export function primaryTrainingStats(samples: TrainingSample[], screened: TrainingScreenedMove[]) {
    const moves = screened.filter(({ gameIndex, ply }) =>
        samples[gameIndex]?.input.candidates.some(
            (move, index) => index < PRIMARY_SAMPLES_PER_GAME && move.ply === ply,
        ),
    );
    return {
        moves,
        games: new Set(moves.map((move) => move.gameIndex)).size,
        best: moves.filter((move) => move.quality === "best").length,
        nearBest: moves.filter((move) => move.quality !== "other").length,
    };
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
    const samples = games.flatMap((review) => sampleTrainingGame(review) ?? []);
    const moves = samples
        .flatMap(({ longThink, review: { game, database, color, identity } }) =>
            longThink ? [{ game, database, color, identity, move: longThink }] : [],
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
        samples,
        pressure: summarizeClockPressure(samples),
    };
}
