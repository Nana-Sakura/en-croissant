import { Chess } from "chessops";
import { parseSan } from "chessops/san";
import { expect, test } from "vitest";
import type { ScoreValue } from "@/bindings";
import { positionFromFen } from "../chessops";
import { classifyMove, offersMaterial } from "../classification";

function line(
    pv: string,
    whiteScore: number,
    multipv: number,
    depth = 20,
    type: ScoreValue["type"] = "cp",
) {
    return {
        nodes: 1000,
        depth,
        multipv,
        nps: 1000,
        score: { value: { type, value: whiteScore }, wdl: null },
        uciMoves: pv.split(" "),
        sanMoves: pv.split(" "),
    };
}

// Stockfish 19, depth 20, MultiPV 3. Chess.com awarded five brilliancies in this
// game. Bb6 retreats to safety, and Qf1+ has an equally fast mate by exchanging rooks.
const cases = [
    {
        name: "18...Bxf2+",
        quality: "brilliant",
        fen: "r4rk1/bpp3p1/p3p2p/N3p2Q/Pn2P3/R1q5/5PPP/2B2RK1 b - - 1 18",
        played: "a7f2",
        lines: [
            line("a7f2 g1h1 f2e1 f1g1", -729, 1),
            line("c3c2 c1e3 a7e3 a3e3", -632, 2),
            line("c3d4 c1e3 d4e4 e3a7", -308, 3),
        ],
    },
    {
        name: "19...Bb6",
        quality: "good",
        fen: "r4rk1/1pp3p1/p3p2p/N3p2Q/Pn2P3/R1q5/5bPP/2B2R1K b - - 1 19",
        played: "f2b6",
        lines: [
            line("f2e1 f1g1 b4d3 h2h4", -709, 1),
            line("f2b6 f1d1 b4d3 h2h3", -601, 2),
            line("f2d4 f1d1 b4d3 h2h3", -574, 3),
        ],
    },
    {
        name: "21...Nd3",
        quality: "brilliant",
        fen: "r4rk1/1pp3p1/pb2p2B/N3p2Q/Pn2P3/R7/2q3PP/3R3K b - - 0 21",
        played: "b4d3",
        lines: [
            line("b4d3 h2h4 c2d1 h5d1", -822, 1),
            line("a8d8 d1d8 f8d8 a3a1", -523, 2),
            line("c2f2 h2h3 a8d8 d1b1", -500, 3),
        ],
    },
    {
        name: "22...Qxd3",
        quality: "brilliant",
        fen: "r4rk1/1pp3p1/pb2p2B/N3p2Q/P3P3/3R4/2q3PP/3R3K b - - 0 22",
        played: "c2d3",
        lines: [
            line("c2d3 h2h4 f8f1 d1f1", -879, 1),
            line("c2f2 h2h3 f2f7 h5g5", 526, 2),
            line("b6d4 h6g7 g8g7 h5g5", 732, 3),
        ],
    },
    {
        name: "23...Qf1+",
        quality: "best",
        fen: "r4rk1/1pp3B1/pb2p3/N3p2Q/P3P3/3q4/6PP/3R3K b - - 0 23",
        played: "d3f1",
        lines: [
            line("f8f1 d1f1 d3f1", -2, 1, 20, "mate"),
            line("d3f1 d1f1 f8f1", -2, 2, 20, "mate"),
            line("a8d8 h5h8 g8f7 h8h5", 0, 3),
        ],
    },
];

test.each(cases)(
    "$name is classified as $quality using the recorded engine lines",
    ({ fen, played, lines, quality }) => {
        const [before] = positionFromFen(fen);
        const verdict = classifyMove({
            color: "black",
            before,
            playedUci: played,
            prevLines: lines,
        });
        expect(verdict.quality).toBe(quality);
    },
);

test("a sound queen sacrifice can be brilliant even in a winning position", () => {
    const before = Chess.default();
    for (const san of [
        "e4",
        "e5",
        "Nf3",
        "d6",
        "d4",
        "Bg4",
        "dxe5",
        "Bxf3",
        "Qxf3",
        "dxe5",
        "Bc4",
        "Nf6",
        "Qb3",
        "Qe7",
        "Nc3",
        "c6",
        "Bg5",
        "b5",
        "Nxb5",
        "cxb5",
        "Bxb5+",
        "Nbd7",
        "O-O-O",
        "Rd8",
        "Rxd7",
        "Rxd7",
        "Rd1",
        "Qe6",
        "Bxd7+",
        "Nxd7",
    ]) {
        before.play(parseSan(before, san)!);
    }
    const queenSacrifice = line("b3b8 d7b8 d1d8", 600, 1, 20);
    const alternative = line("d1d7", 200, 2, 20);
    const input = { before, color: "white", playedUci: "b3b8" } as const;
    expect(classifyMove({ ...input, prevLines: [queenSacrifice, alternative] }).quality).toBe(
        "brilliant",
    );
    expect(offersMaterial(before, ["b3b8"], 300)).toBe(true);
    expect(
        classifyMove({
            ...input,
            prevLines: [queenSacrifice, alternative].map((entry) => ({ ...entry, depth: 15 })),
        }).quality,
    ).toBe("great");
    expect(
        classifyMove({
            ...input,
            prevLines: [queenSacrifice, line("d1d7", 850, 2, 20)],
        }).quality,
    ).toBe("best");
});

test("a piece offer counts when the engine chooses to decline it", () => {
    const [before] = positionFromFen("4k3/8/8/3p4/8/8/8/3QK2b w - - 0 1");
    expect(offersMaterial(before!, ["d1d5", "e8f8"], 300)).toBe(true);
});

test("a pinned piece cannot accept a sacrifice", () => {
    const [before] = positionFromFen("4k3/4r3/7Q/8/8/8/8/4R1K1 w - - 0 1");
    expect(offersMaterial(before!, ["h6h7"], 300)).toBe(false);
});

test("a legal capture that loses material after a recapture is not a sacrifice", () => {
    const [before] = positionFromFen("4k3/8/8/8/3r4/2N2P2/8/4K3 w - - 0 1");
    expect(offersMaterial(before!, ["c3e4"], 300)).toBe(false);
});

test("moving elsewhere while the queen is already hanging does not offer it again", () => {
    const [before] = positionFromFen("4k3/3r3Q/8/8/8/8/8/6K1 w - - 0 1");
    expect(offersMaterial(before!, ["g1f1", "d7h7"], 300)).toBe(false);
});

test("a declined exchange offer needs more evidence at higher ratings", () => {
    const fen = "r1bq2k1/pp2p1bp/1nn2rp1/3p4/8/2N1BNQ1/PPP2PPP/2KR1B1R b - - 1 13";
    const [before] = positionFromFen(fen);
    const input = {
        before,
        color: "black",
        playedUci: "f6f3",
        prevLines: [line("f6f3 a2a3", 0, 1, 22), line("c8f5 e3b6", 0, 2, 22)],
    } as const;
    expect(classifyMove({ ...input, rating: 1200 }).quality).toBe("brilliant");
    expect(classifyMove({ ...input, rating: 2200 }).quality).toBe("best");
});


test("moving a defender can offer a different piece", () => {
    const [before] = positionFromFen("4k3/8/8/8/3r4/8/3Q4/3R2K1 w - - 0 1");
    expect(offersMaterial(before!, ["d1a1", "d4d2"], 500)).toBe(true);
});

test("an absolutely pinned piece cannot recapture after the offer is accepted", () => {
    const [pinned] = positionFromFen("3rr1k1/8/8/8/8/4R3/2Q5/4K3 w - - 0 1");
    const [unpinned] = positionFromFen("3r1rk1/8/8/8/8/4R3/2Q5/4K3 w - - 0 1");
    expect(offersMaterial(pinned!, ["c2d3", "d8d3"], 500)).toBe(true);
    expect(offersMaterial(unpinned!, ["c2d3", "d8d3"], 500)).toBe(false);
});

test("a sacrifice that saves equality from a worse position is great", () => {
    const [before] = positionFromFen("4k3/8/8/8/3r4/8/3Q4/3R2K1 w - - 0 1");
    const result = classifyMove({
        before,
        color: "white",
        playedUci: "d1a1",
        prevLines: [line("d1a1 d4d2", 0, 1), line("g1f1", -300, 2)],
    });
    expect(result.quality).toBe("great");
});
