import { makeUci, opposite } from "chessops";
import { atom, useAtomValue } from "jotai";
import { useContext, useMemo } from "react";
import useSWRImmutable from "swr/immutable";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { type BestMoves, commands } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
    activeTabAtom,
    engineMovesFamily,
    firstEngineWithLinesFamily,
    moveQualityMinDepthAtom,
    showMoveQualityAtom,
} from "@/state/atoms";
import { getVariationLine } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { classifyMove, type MoveQualityResult } from "@/utils/classification";
import { expectedPoints } from "@/utils/score";
import { getNodeAtPath } from "@/utils/treeReducer";

const EMPTY_LINES_MAP = atom<Map<string, BestMoves[]>>(new Map());

type DisplayedQuality = MoveQualityResult & { source: "report" | "engine" };
const REPORT_DEPTH_MARGIN = 4;

/** Prefer the report until the cached engine evidence is substantially deeper. */
export function useMoveQuality(): DisplayedQuality | null {
    const store = useContext(TreeStateContext);
    const enabled = useAtomValue(showMoveQualityAtom);
    const minDepth = useAtomValue(moveQualityMinDepthAtom);
    const tab = useAtomValue(activeTabAtom);

    const rootFen = useStore(store!, (s) => s.root.fen);
    const headers = useStore(store!, (s) => s.headers);
    const moves = useStore(
        store!,
        useShallow((s) => getVariationLine(s.root, s.position)),
    );
    const node = useStore(store!, (s) => getNodeAtPath(s.root, s.position));
    const parentNode = useStore(store!, (s) => getNodeAtPath(s.root, s.position.slice(0, -1)));

    const parentMoves = useMemo(() => moves.slice(0, -1), [moves]);
    const engineId = useAtomValue(
        firstEngineWithLinesFamily({ fen: rootFen, gameMoves: parentMoves }),
    );
    const linesMap = useAtomValue(
        engineId && tab ? engineMovesFamily({ tab, engine: engineId }) : EMPTY_LINES_MAP,
    );
    const lines = linesMap.get(`${rootFen}:${parentMoves.join(",")}`);
    const nextLines = linesMap.get(`${rootFen}:${moves.join(",")}`);
    const precedingLines = linesMap.get(`${rootFen}:${moves.slice(0, -2).join(",")}`);

    // The opening book lives in the Rust side and contains every position of
    // the named opening lines.
    const bookFen =
        enabled && (node.reportQuality === undefined || node.reportQuality === "none")
            ? node.fen
            : null;
    const { data: inBook } = useSWRImmutable(bookFen ? ["opening-book", bookFen] : null, () =>
        commands.isPositionInBook(bookFen!),
    );

    return useMemo<DisplayedQuality | null>(() => {
        if (!enabled || moves.length === 0 || !node.move) return null;
        const [before] = positionFromFen(parentNode.fen);
        const [after] = positionFromFen(node.fen);
        const color = before?.turn ?? (node.halfMoves % 2 === 1 ? "white" : "black");
        const reportEvaluation = node.reportEvaluation;
        const reportBestPoints = reportEvaluation
            ? expectedPoints(reportEvaluation.best, color)
            : null;
        const reportPlayedPoints = reportEvaluation
            ? expectedPoints(reportEvaluation.played, color)
            : null;
        const report: DisplayedQuality | null =
            node.reportQuality && node.reportQuality !== "none"
                ? {
                      quality: node.reportQuality,
                      source: "report",
                      evaluation: reportEvaluation ?? undefined,
                      loss:
                          reportBestPoints !== null && reportPlayedPoints !== null
                              ? Math.max(0, reportBestPoints - reportPlayedPoints)
                              : undefined,
                  }
                : null;
        const requiredDepth = report
            ? Math.max(minDepth, (node.reportDepth ?? minDepth) + REPORT_DEPTH_MARGIN)
            : minDepth;
        if (report && (report.quality === "book" || (lines?.[0]?.depth ?? 0) < requiredDepth)) {
            return report;
        }

        const qualifiedLines = (lines?.[0]?.depth ?? 0) >= minDepth ? lines : undefined;
        const nextLine = nextLines?.[0];
        const qualifiedNext = nextLine && nextLine.depth >= minDepth ? nextLine : undefined;

        const previousWasBook = parentNode.book === true;
        let previousEvaluation = previousWasBook ? null : parentNode.reportEvaluation;
        if (
            !previousWasBook &&
            parentNode.move &&
            precedingLines?.[0] &&
            precedingLines[0].depth >= minDepth
        ) {
            const previous = classifyMove({
                color: opposite(color),
                playedUci: makeUci(parentNode.move),
                playedSan: parentNode.san,
                prevLines: precedingLines,
                nextScore: qualifiedLines?.[0]?.score.value,
                nextDepth: qualifiedLines?.[0]?.depth,
                rating: color === "white" ? headers.black_elo : headers.white_elo,
            });
            if (
                previous.evaluation &&
                (!previousEvaluation ||
                    (previous.depth ?? 0) > (parentNode.reportDepth ?? minDepth))
            ) {
                previousEvaluation = previous.evaluation;
            }
        }

        const live = classifyMove({
            playedUci: makeUci(node.move),
            playedSan: node.san,
            color,
            before,
            after,
            previousMove: parentNode.move,
            prevLines: qualifiedLines,
            nextScore: qualifiedNext?.score.value,
            nextDepth: qualifiedNext?.depth,
            isBook: inBook === true || node.book === true,
            previousEvaluation,
            rating: color === "white" ? headers.white_elo : headers.black_elo,
        });
        if (report && (live.quality === "none" || (live.depth ?? 0) < requiredDepth)) return report;
        return { ...live, source: "engine" };
    }, [
        enabled,
        minDepth,
        inBook,
        moves.length,
        node,
        parentNode,
        lines,
        nextLines,
        precedingLines,
        headers,
    ]);
}
