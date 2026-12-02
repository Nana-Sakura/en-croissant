import { Button, Group, Paper, Stack, Table, Text, Title } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TrainingOpening } from "@/bindings";
import {
  formatMoveNumber,
  type ReviewEntry,
  type TrainingSample,
  type TrainingStyle,
} from "@/utils/trainingReview";

type OpenPosition = (entry: ReviewEntry, options?: { beforeMove: boolean }) => Promise<void>;

export default function TrainingProfile({
  samples,
  openings,
  openingUnavailable,
  openingMove,
  openMove,
}: {
  samples: TrainingSample[];
  openings?: (TrainingOpening | null)[];
  openingUnavailable: boolean;
  openingMove: string | null;
  openMove: OpenPosition;
}) {
  const { t, i18n } = useTranslation();
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const lines = new Map<
    string | null,
    { games: number; own: number; opponent: number; examples: ReviewEntry[] }
  >();
  let own = 0;
  let opponent = 0;
  let stayed = 0;
  openings?.forEach((opening, index) => {
    const review = samples[index]?.review;
    if (!opening || !review) return;
    const row = lines.get(opening.opening) ?? { games: 0, own: 0, opponent: 0, examples: [] };
    row.games++;
    const ply = opening.departurePly;
    if (ply === null) {
      stayed++;
    } else if ((ply % 2 === 1) === (review.color === "white")) {
      own++;
      row.own++;
      const move = review.decisions.find((decision) => decision.ply === ply);
      if (move)
        row.examples.push({
          game: review.game,
          color: review.color,
          identity: review.identity,
          database: review.database,
          move,
        });
    } else {
      opponent++;
      row.opponent++;
    }
    lines.set(opening.opening, row);
  });
  const openingGames = own + opponent + stayed;
  const styleMetrics: { key: keyof TrainingStyle; label: string }[] = [
    { key: "check", label: t("Home.Training.StyleCheck") },
    { key: "capture", label: t("Home.Training.StyleCapture") },
    { key: "queenTrade", label: t("Home.Training.StyleQueenTrade") },
  ];
  return (
    <Stack gap="sm">
      <Paper p="sm" withBorder>
        <Stack gap="xs">
          <Title order={4}>{t("Home.Training.OpeningReview")}</Title>
          {openings && openingGames > 0 ? (
            <>
              <Text size="sm">
                {t("Home.Training.OpeningSummary", { own, opponent, stayed, games: openingGames })}
              </Text>
              <Text size="xs" c="dimmed">
                {t("Home.Training.OpeningMethod")}
              </Text>
              <Table.ScrollContainer minWidth={490}>
                <Table fz="sm">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t("Home.Training.OpeningLine")}</Table.Th>
                      <Table.Th>{t("Home.Training.OpeningSelf")}</Table.Th>
                      <Table.Th>{t("Home.Training.OpeningOpponent")}</Table.Th>
                      <Table.Th>{t("Home.Training.OpeningExample")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {[...lines]
                      .sort(([, a], [, b]) => b.own - a.own || b.games - a.games)
                      .slice(0, 5)
                      .map(([name, row]) => {
                        const [example] = row.examples;
                        return (
                          <Table.Tr key={name ?? ""}>
                            <Table.Th scope="row">
                              {name ?? t("Home.Training.OpeningUnnamed")}
                            </Table.Th>
                            <Table.Td>
                              {row.own} / {row.games}
                            </Table.Td>
                            <Table.Td>
                              {row.opponent} / {row.games}
                            </Table.Td>
                            <Table.Td>
                              {example ? (
                                <Button
                                  size="compact-sm"
                                  variant="light"
                                  loading={openingMove === example.identity}
                                  disabled={openingMove !== null}
                                  onClick={() => void openMove(example, { beforeMove: true })}
                                >
                                  {t("Home.Training.OpenBeforeMove", {
                                    move: formatMoveNumber(example.move.ply),
                                  })}
                                </Button>
                              ) : (
                                "—"
                              )}
                            </Table.Td>
                          </Table.Tr>
                        );
                      })}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </>
          ) : (
            <Text size="sm" c="dimmed">
              {openingUnavailable || openings
                ? t("Home.Training.OpeningUnavailable")
                : t("Home.Training.OpeningLoading")}
            </Text>
          )}
        </Stack>
      </Paper>
      <Paper p="sm" withBorder>
        <Stack gap="xs">
          <Title order={4}>{t("Home.Training.StyleProfile")}</Title>
          <Text size="xs" c="dimmed">
            {t("Home.Training.StyleMethod")}
          </Text>
          {styleMetrics.map(({ key, label }) => {
            let available = 0;
            let played = 0;
            let games = 0;
            for (const { style } of samples) {
              available += style[key].available;
              played += style[key].played;
              games += Number(style[key].available > 0);
            }
            return (
              <Group key={key} justify="space-between" gap="xs">
                <Text size="sm">{label}</Text>
                <Text size="sm" fw={600}>
                  {available
                    ? t("Home.Training.StyleRate", {
                        played,
                        available,
                        games,
                        percent: percent.format(played / available),
                      })
                    : "—"}
                </Text>
              </Group>
            );
          })}
        </Stack>
      </Paper>
    </Stack>
  );
}
