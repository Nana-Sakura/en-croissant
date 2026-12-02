import {
  IconBook,
  IconCircleCheck,
  IconRosetteDiscountCheck,
  IconThumbUp,
} from "@tabler/icons-react";
import type { Color, Square } from "chessops";
import { useTranslation } from "react-i18next";
import { QUALITY_INFO } from "@/utils/classification";
import MoveHint from "./MoveHint";

const qualityIcons = {
  book: IconBook,
  best: IconRosetteDiscountCheck,
  excellent: IconCircleCheck,
  good: IconThumbUp,
};

export default function MoveQualityHint({
  square,
  orientation,
  quality,
}: {
  square: Square;
  orientation: Color;
  quality: keyof typeof qualityIcons;
}) {
  const { t } = useTranslation();
  const { color, translationKey } = QUALITY_INFO[quality];
  const Icon = qualityIcons[quality];

  return (
    <MoveHint
      square={square}
      orientation={orientation}
      color={color}
      label={t(`Annotate.${translationKey}`)}
    >
      <Icon size="68%" color="white" aria-hidden="true" />
    </MoveHint>
  );
}
