import { parsePgn } from "chessops/pgn";
import type { Token } from "@/bindings";
import { innerParsePGN } from "../chess";

// Exercise the frontend PGN importer without requiring Tauri's lexer process.
export function importMainline(pgn: string) {
    const game = parsePgn(pgn)[0];
    const tokens: Token[] = [];
    for (const comment of game.comments ?? []) tokens.push({ type: "Comment", value: comment });
    for (const move of game.moves.mainline()) {
        tokens.push({ type: "San", value: move.san });
        for (const nag of move.nags ?? []) tokens.push({ type: "Nag", value: `$${nag}` });
        for (const comment of move.comments ?? []) tokens.push({ type: "Comment", value: comment });
    }
    return innerParsePGN(tokens, game.headers.get("FEN"));
}
