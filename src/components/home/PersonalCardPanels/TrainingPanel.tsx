import {
  Alert,
  Button,
  Group,
  Loader,
  Paper,
  Select,
  Stack,
  Text,
  Title,
  Tooltip,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { atom, useAtom, useSetAtom } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import useSWR from "swr";
import { activeTabAtom, tabsAtom } from "@/state/atoms";
import { createTab } from "@/utils/tabs";
import {
  formatMoveNumber,
  loadTrainingReview,
  TRAINING_GAME_LIMIT,
  trainingStartDate,
  type ReviewEntry,
  type TrainingSource,
  type TrainingSpeed,
} from "@/utils/trainingReview";
import TrainingDiagnosis from "./TrainingDiagnosis";
import TrainingHistory from "./TrainingHistory";

const trainingFiltersAtom = atom<{ speed: TrainingSpeed; days: number }>({
  speed: "rapid",
  days: 90,
});

export default function TrainingPanel({ sources }: { sources: TrainingSource[] }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const [{ speed, days }, setFilters] = useAtom(trainingFiltersAtom);
  const [openingMove, setOpeningMove] = useState<string | null>(null);
  const from = trainingStartDate(days);
  const scope = JSON.stringify([sources, speed, days]);
  const { data, error, isLoading } = useSWR(
    sources.length ? (["training-review", sources, speed, from] as const) : null,
    ([, sources, speed, from]) => loadTrainingReview(sources, speed, from),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const elapsedFormat = new Intl.NumberFormat(i18n.resolvedLanguage, {
    style: "unit",
    unit: "second",
    maximumFractionDigits: 1,
  });
  const pressure = data?.pressure;
  const example = pressure?.example;
  const speedOptions: { value: TrainingSpeed; label: string }[] = [
    { value: "rapid", label: t("TimeControl.Rapid") },
    { value: "blitz", label: t("TimeControl.Blitz") },
    { value: "classical", label: t("TimeControl.Classical") },
    { value: "bullet", label: t("TimeControl.Bullet") },
    { value: "ultra_bullet", label: t("TimeControl.UltraBullet") },
  ];

  async function openMove(
    { game, color, database, identity, move }: ReviewEntry,
    { beforeMove = false } = {},
  ) {
    setOpeningMove(identity);
    try {
      await createTab({
        tab: { name: `${game.white} - ${game.black}`, type: "analysis" },
        setTabs,
        setActiveTab,
        pgn: game.moves,
        headers: { ...game, orientation: color },
        gameOrigin: { kind: "database", database, gameId: game.id },
        position: Array<number>(beforeMove ? move.ply - 1 : move.ply).fill(0),
      });
      await navigate({ to: "/" });
    } catch {
      notifications.show({ color: "red", message: t("Home.Training.OpenFailed") });
    } finally {
      setOpeningMove(null);
    }
  }

  return (
    <Stack gap="md">
      <Group gap="sm" align="end">
        <Select
          label={t("Board.Database.TimeControl")}
          data={speedOptions}
          value={speed}
          onChange={(value) => {
            const selected = speedOptions.find((option) => option.value === value);
            if (selected) setFilters({ speed: selected.value, days });
          }}
          allowDeselect={false}
        />
        <Select
          label={t("Home.Training.DateRange")}
          data={[30, 90, 365].map((days) => ({
            value: String(days),
            label:
              days === 365 ? t("Home.Personal.OneYear") : t("Home.Personal.Days", { count: days }),
          }))}
          value={String(days)}
          onChange={(value) => value && setFilters({ speed, days: Number(value) })}
          allowDeselect={false}
        />
      </Group>
      {isLoading && <Loader size="sm" />}
      {!sources.length && (
        <Text size="sm" c="dimmed">
          {t("Home.Training.NoSources")}
        </Text>
      )}
      {(error || Boolean(data?.failedSources)) && (
        <Alert color="orange">{t("Home.Training.LoadFailed")}</Alert>
      )}
      {data && (
        <>
          <Text size="sm" c="dimmed">
            {t("Home.Training.Coverage", {
              games: data.games,
              limit: TRAINING_GAME_LIMIT,
              timedGames: data.gamesWithTime,
              timedMoves: data.timedMoves,
              moves: data.totalMoves,
            })}
          </Text>
          {pressure && (
            <Paper p="sm" withBorder>
              <Stack gap={4}>
                <Text fw={600} size="sm">
                  {t("Home.Training.PressureCoverage", {
                    count: pressure.pressured,
                    moves: pressure.moves,
                  })}
                </Text>
                {pressure.median !== null && (
                  <Text size="sm">
                    {t("Home.Training.PressureStreak", {
                      games: pressure.games,
                      count: pressure.sustained,
                      median: pressure.median,
                    })}
                  </Text>
                )}
                <Text size="xs" c="dimmed">
                  {t("Home.Training.PressureDescription")}
                </Text>
                {example?.move.timing && (
                  <Group gap="xs">
                    <Button
                      size="compact-sm"
                      variant="light"
                      loading={openingMove === example.identity}
                      disabled={openingMove !== null}
                      onClick={() => void openMove(example, { beforeMove: true })}
                    >
                      {t("Home.Training.PressureReview")}
                    </Button>
                    <Text size="xs" c="dimmed">
                      {[
                        example.game.date,
                        example.game.time_control,
                        `${formatMoveNumber(example.move.ply)} ${example.move.san}`,
                        `${example.move.timing.estimated ? "≈ " : ""}${elapsedFormat.format(example.move.timing.elapsed)}`,
                        example.move.timing.window &&
                          t("Home.Training.PressureLimit", {
                            time: elapsedFormat.format(example.move.timing.window.pressure),
                          }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </Group>
                )}
              </Stack>
            </Paper>
          )}
          {!data.games && (
            <Text size="sm" c="dimmed">
              {t("Home.Personal.NoGames")}
            </Text>
          )}
          {data.games > 0 && !data.moves.length && (
            <Text size="sm" c="dimmed">
              {t(data.timedMoves ? "Home.Training.NoLongThinks" : "Home.Training.NoTimedMoves")}
            </Text>
          )}
          <TrainingDiagnosis
            samples={data.samples}
            scope={scope}
            openingMove={openingMove}
            openMove={openMove}
          />
        </>
      )}
      <TrainingHistory scope={scope} />
      {data && data.moves.length > 0 && (
        <Stack gap="xs">
          <Title order={4}>{t("Home.Training.LongestMoves")}</Title>
          {data.moves.map((entry) => {
            const { game, color, identity, move } = entry;
            const notation = `${formatMoveNumber(move.ply)} ${move.san}`;
            const elapsed = elapsedFormat.format(move.elapsed);
            return (
              <Paper key={identity} p="sm" withBorder>
                <Group justify="space-between">
                  <div>
                    <Group gap="xs">
                      <Text fw={600}>{notation}</Text>
                      {move.estimated ? (
                        <Tooltip label={t("Home.Training.EstimatedTime")}>
                          <Text size="sm" c="dimmed">
                            ≈ {elapsed}
                          </Text>
                        </Tooltip>
                      ) : (
                        <Text size="sm" c="dimmed">
                          {elapsed}
                        </Text>
                      )}
                      {move.window && (
                        <Text c="dimmed" size="xs">
                          {t("Home.Training.LongLimit", {
                            time: elapsedFormat.format(move.window.long),
                          })}
                        </Text>
                      )}
                    </Group>
                    <Text c="dimmed" size="xs">
                      {[
                        `${game.white} – ${game.black}`,
                        t(color === "white" ? "Home.Personal.AsWhite" : "Home.Personal.AsBlack"),
                        game.date,
                        game.time_control,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </div>
                  <Button
                    size="compact-sm"
                    variant="light"
                    loading={openingMove === identity}
                    disabled={openingMove !== null && openingMove !== identity}
                    onClick={() => void openMove(entry)}
                  >
                    {t("Home.Personal.OpenInAnalysis")}
                  </Button>
                </Group>
              </Paper>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}
