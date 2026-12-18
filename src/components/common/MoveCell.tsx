import { Box, rgba, Tooltip, useMantineTheme } from "@mantine/core";
import { IconBook, IconFlag } from "@tabler/icons-react";
import { useAtom } from "jotai";
import type { ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { currentShowCommentsAtom, moveNotationTypeAtom } from "@/state/atoms";
import { ANNOTATION_INFO, type Annotation, addPieceSymbol } from "@/utils/annotation";
import { QUALITY_INFO } from "@/utils/classification";
import classes from "./MoveCell.module.css";

interface MoveCellProps {
  annotations: Annotation[];
  /** Display the opening-book icon independently of PGN glyphs. */
  book?: boolean;
  isStart: boolean;
  isCurrentVariation: boolean;
  move: string;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  fullWidth?: boolean;
  rightAccessory?: ReactNode;
  ref?: RefObject<HTMLButtonElement>;
}

function MoveCell({ ref, ...props }: MoveCellProps) {
  const { t } = useTranslation();
  const [moveNotationType] = useAtom(moveNotationTypeAtom);
  const [showComments] = useAtom(currentShowCommentsAtom);
  const visualAnnotation = showComments ? (props.annotations[0] ?? "") : "";

  const color = ANNOTATION_INFO[visualAnnotation]?.color || "gray";
  const theme = useMantineTheme();
  const palette = theme.colors[color];
  const accent = palette[6];
  const warm = color === "yellow" || color === "orange" || color === "lime";

  return (
    <Box
      ref={ref}
      component="button"
      aria-current={props.isCurrentVariation ? "step" : undefined}
      className={`${classes.cell} ${props.fullWidth ? classes.cellFullWidth : ""}`}
      style={{
        "--light-color": palette[warm ? 9 : 8],
        "--dark-color": palette[color === "gray" ? 1 : 4],
        "--move-hover-bg": rgba(accent, 0.1),
        "--move-selected-bg": rgba(accent, 0.2),
        "--move-accent": accent,
      }}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
    >
      <Box component="span" className={classes.moveText}>
        {props.isStart && <IconFlag style={{ marginRight: 5 }} size="0.875rem" />}
        {moveNotationType === "symbols" ? addPieceSymbol(props.move) : props.move}
        {showComments ? props.annotations.join("") : ""}
        {showComments && props.book && (
          <Tooltip label={t("Annotate.Book")} withArrow>
            <Box
              component="span"
              c={QUALITY_INFO.book.color}
              style={{ marginLeft: 3, verticalAlign: "middle" }}
            >
              <IconBook size="0.75rem" style={{ display: "inline" }} />
            </Box>
          </Tooltip>
        )}
      </Box>
      {props.rightAccessory && (
        <Box component="span" className={classes.rightAccessory}>
          {props.rightAccessory}
        </Box>
      )}
    </Box>
  );
}

export default MoveCell;
