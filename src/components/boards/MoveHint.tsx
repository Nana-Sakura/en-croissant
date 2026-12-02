import { Box, type MantineColor } from "@mantine/core";
import type { Color, Square } from "chessops";
import type { ReactNode } from "react";
import { squareToCoordinates } from "@/utils/chessops";

export default function MoveHint({
  square,
  orientation,
  color,
  label,
  children,
}: {
  square: Square;
  orientation: Color;
  color: MantineColor;
  label: string;
  children: ReactNode;
}) {
  const { file, rank } = squareToCoordinates(square, orientation);

  return (
    <Box
      pos="absolute"
      w="12.5%"
      h="12.5%"
      style={{
        left: `${(file - 1) * 12.5}%`,
        top: `${(8 - rank) * 12.5}%`,
        pointerEvents: "none",
        // Above Chessground pieces (including dragged pieces), below the promotion dialog.
        zIndex: 12,
      }}
    >
      <Box
        role="img"
        aria-label={label}
        pos="absolute"
        w="45%"
        h="45%"
        bg={color}
        style={{
          left: "67.5%",
          top: "-18%",
          borderRadius: "50%",
          boxShadow: "0 1px 2px rgba(0, 0, 0, 0.35)",
          display: "grid",
          placeItems: "center",
        }}
      >
        {children}
      </Box>
    </Box>
  );
}
