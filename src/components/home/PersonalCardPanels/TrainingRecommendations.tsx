import { Button, Group, Paper, Stack, Text, Title } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TrainingFinding } from "@/bindings";
import type { GamePhase } from "@/utils/phase";
import type { trainingPractice } from "@/utils/trainingPractice";
import {
  formatMoveNumber,
  type ReviewEntry,
  type TrainingTimingGroup,
} from "@/utils/trainingReview";

export type ReviewedTrainingMove = {
  finding: TrainingFinding;
  group: TrainingTimingGroup;
  phase: GamePhase;
  bookDeparture: boolean;
  practice?: ReturnType<typeof trainingPractice>;
  entry: ReviewEntry;
};

export default function TrainingRecommendations({
  findings,
  openingMove,
  openPosition,
}: {
  findings: ReviewedTrainingMove[];
  openingMove: string | null;
  openPosition: (entry: ReviewEntry) => Promise<void>;
}) {
  const { t } = useTranslation();
  const recommendations = [
    {
      key: "quick",
      matches: (move: ReviewedTrainingMove) => move.group === "quick",
      kind: "loss",
      title: t("Home.Training.RecommendQuickTitle"),
      description: t("Home.Training.RecommendQuickDescription"),
    },
    {
      key: "longLoss",
      matches: (move: ReviewedTrainingMove) => move.group === "longThink",
      kind: "loss",
      title: t("Home.Training.RecommendLongTitle"),
      description: t("Home.Training.RecommendLongDescription"),
    },
    {
      key: "longReplay",
      matches: (move: ReviewedTrainingMove) => move.group === "longThink",
      kind: "nearBest",
      title: t("Home.Training.RecommendReplayTitle"),
      description: t("Home.Training.RecommendReplayDescription"),
    },
    {
      key: "opening",
      matches: (move: ReviewedTrainingMove) => move.bookDeparture,
      kind: "loss",
      title: t("Home.Training.RecommendOpeningTitle"),
      description: t("Home.Training.RecommendOpeningDescription"),
    },
    {
      key: "mateInOne",
      matches: (move: ReviewedTrainingMove) =>
        move.practice === "allowedMateInOne" || move.practice === "missedMateInOne",
      kind: "loss",
      title: t("Home.Training.RecommendMateTitle"),
      description: t("Home.Training.RecommendMateDescription"),
    },
    {
      key: "hangingPiece",
      matches: (move: ReviewedTrainingMove) => move.practice === "hangingPiece",
      kind: "loss",
      title: t("Home.Training.RecommendHangingTitle"),
      description: t("Home.Training.RecommendHangingDescription"),
    },
    {
      key: "endgame",
      matches: (move: ReviewedTrainingMove) => move.phase === "endgame",
      kind: "loss",
      title: t("Home.Training.RecommendEndgameTitle"),
      description: t("Home.Training.RecommendEndgameDescription"),
    },
  ] as const;
  const cards = recommendations.flatMap(({ key, matches, kind, title, description }) => {
    const evidence = findings.filter((item) => matches(item) && item.finding.kind === kind);
    if (!evidence.length) return [];
    const games = new Set(evidence.map(({ entry }) => entry.identity)).size;
    const [example] = evidence.sort((a, b) => {
      const lossDifference = b.finding.loss - a.finding.loss;
      return (
        (kind === "loss" ? lossDifference : -lossDifference) ||
        a.finding.gameIndex - b.finding.gameIndex ||
        a.finding.ply - b.finding.ply
      );
    });
    return [
      {
        key,
        title,
        description,
        positions: evidence.length,
        games,
        entry: example.entry,
      },
    ];
  });
  if (!cards.length) return null;

  return (
    <Stack gap="xs">
      <Title order={5}>{t("Home.Training.Recommendations")}</Title>
      {cards.map(({ key, title, description, positions, games, entry }) => {
        const { game, identity, move } = entry;
        return (
          <Paper key={key} p="sm" withBorder>
            <Stack gap={4}>
              <Group justify="space-between" align="start">
                <Text fw={600} size="sm">
                  {title}
                </Text>
                <Text size="xs" c="dimmed">
                  {t("Home.Training.RecommendEvidence", { positions, games })}
                </Text>
              </Group>
              <Text size="sm">{description}</Text>
              <Group gap="xs">
                <Button
                  size="compact-sm"
                  variant="light"
                  loading={openingMove === identity}
                  disabled={openingMove !== null}
                  onClick={() => void openPosition(entry)}
                >
                  {t("Home.Training.OpenBeforeMove", { move: formatMoveNumber(move.ply) })}
                </Button>
                <Text size="xs" c="dimmed">
                  {game.white} – {game.black}
                </Text>
              </Group>
            </Stack>
          </Paper>
        );
      })}
    </Stack>
  );
}
