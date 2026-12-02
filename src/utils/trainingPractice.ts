import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { isNormal } from "chessops/types";
import { makeUci, parseUci } from "chessops/util";
import type { TrainingFinding } from "@/bindings";

export const practiceThemes = {
    allowedMateInOne: "mateIn1",
    missedMateInOne: "mateIn1",
    hangingPiece: "hangingPiece",
    pawnEndgame: "pawnEndgame",
    rookEndgame: "rookEndgame",
    endgame: "endgame",
} as const;

export function trainingPractice(
    mainline: readonly string[],
    finding: TrainingFinding,
    endgame: boolean,
): keyof typeof practiceThemes | undefined {
    if (finding.kind !== "loss" || finding.ply < 1 || finding.ply > mainline.length) return;
    const before = Chess.default();
    for (let index = 0; index < finding.ply - 1; index++) {
        const move = parseUci(mainline[index]);
        if (!move || !before.isLegal(move)) return;
        before.play(move);
    }

    const playedSan = finding.playedLine[0] ?? "";
    const replySan = finding.playedLine[1] ?? "";
    const bestSan = finding.bestLine[0] ?? "";
    const played = parseSan(before, playedSan);
    if (!played || makeUci(played) !== mainline[finding.ply - 1]) return;

    const after = before.clone();
    after.play(played);
    const reply = parseSan(after, replySan);
    if (reply && replySan.endsWith("#")) {
        const position = after.clone();
        position.play(reply);
        if (position.isCheckmate()) return "allowedMateInOne";
    }
    if (bestSan.endsWith("#")) {
        const best = parseSan(before, bestSan);
        if (best) {
            const position = before.clone();
            position.play(best);
            if (position.isCheckmate()) return "missedMateInOne";
        }
    }

    // Only flag an immediate capture of a piece after a quiet, non-promoting move.
    if (
        isNormal(played) &&
        !playedSan.includes("x") &&
        !played.promotion &&
        reply &&
        isNormal(reply)
    ) {
        const victim = after.board.get(reply.to);
        if (victim?.color === before.turn && victim.role !== "pawn" && victim.role !== "king") {
            after.play(reply);
            const recapture = [...after.allDests().values()].some((dests) => dests.has(reply.to));
            if (!recapture) return "hangingPiece";
        }
    }

    if (!endgame) return;
    const { board } = before;
    const pieces = board.occupied.diff(board.king).diff(board.pawn);
    if (pieces.isEmpty() && board.pawn.nonEmpty()) return "pawnEndgame";
    if (pieces.nonEmpty() && pieces.diff(board.rook).isEmpty()) return "rookEndgame";
    return "endgame";
}
