import { Badge, Tooltip } from "@mantine/core";
import { IconBook } from "@tabler/icons-react";
import { useContext, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useMoveQuality } from "@/hooks/useMoveQuality";
import { annotationForQuality, QUALITY_INFO } from "@/utils/classification";
import { getNodeAtPath } from "@/utils/treeReducer";

/**
 * Small badge showing how good the move that led to the current position was.
 * Rendered next to the material count under the board. Renders nothing while
 * the engine has not produced usable lines for the parent position.
 *
 * As a side effect the judgement is stored on the current node, which makes it
 * appear in the move notation automatically while analysing manually. That
 * annotation is session-only and never marks the game dirty.
 */
export function MoveQualityBadge() {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const setEngineJudgment = useStore(store, (s) => s.setEngineJudgment);
  const position = useStore(store, (s) => s.position);
  const quality = useMoveQuality();
  const qualityName = quality?.quality;
  const source = quality?.source;
  const engineQuality = useStore(store, (s) => getNodeAtPath(s.root, s.position).engineQuality);

  useEffect(() => {
    if (source === "report") {
      if (engineQuality !== undefined) setEngineJudgment({ path: position });
    } else if (qualityName && qualityName !== "none" && qualityName !== engineQuality) {
      setEngineJudgment({
        annotation: annotationForQuality(qualityName) || null,
        quality: qualityName,
        book: qualityName === "book" ? true : undefined,
        path: position,
      });
    }
  }, [engineQuality, qualityName, source, position, setEngineJudgment]);

  if (!quality || quality.quality === "none") {
    return null;
  }

  const info = QUALITY_INFO[quality.quality];
  const label = t(`Annotate.${info.translationKey}`);
  const best = quality.bestSan ?? quality.bestUci;
  const tooltip =
    quality.isBest || !best ? label : `${label} · ${t("Board.Analysis.BestMove", { move: best })}`;

  return (
    <Tooltip label={tooltip} withArrow>
      <Badge
        size="sm"
        variant="light"
        color={info.color}
        radius="sm"
        style={{ flexShrink: 0, textTransform: "none" }}
        leftSection={quality.quality === "book" ? <IconBook size="0.75rem" /> : undefined}
      >
        {label}
      </Badge>
    </Tooltip>
  );
}
