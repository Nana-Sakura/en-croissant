import { positionFromFen } from "@/utils/chessops";
import { getTerminalScore, positionPoints, resolveMateScore } from "@/utils/score";
import type { TreeNode } from "@/utils/treeReducer";

export function getChartEvaluation(
    node: Pick<TreeNode, "score" | "fen" | "children">,
): number | undefined {
    const score = node.score
        ? resolveMateScore(node.score.value, node.fen)
        : node.children.length === 0
          ? getTerminalScore(positionFromFen(node.fen)[0])
          : null;
    const points = score && positionPoints(score, "white");
    return points == null ? undefined : points / 50 - 1;
}
