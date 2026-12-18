import { Button, Group, SegmentedControl, Stack, Text, Tooltip } from "@mantine/core";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { events } from "@/bindings";
import { enginesAtom } from "@/state/atoms";
import type { LocalEngine } from "@/utils/engines";
import { estimatePlayerFromDatabase, type EstimateSource } from "@/utils/playerEstimate";
import {
  loadPlayerEstimate,
  loadPlayerEstimateMode,
  PLAYER_ESTIMATE_MODE_GAMES,
  savePlayerEstimate,
  savePlayerEstimateMode,
  type PlayerEstimateMode,
} from "@/utils/playerEstimateStorage";
import type { PerformanceProfile } from "@/utils/performance";
import { GAME_PHASES } from "@/utils/phase";

const MODES = Object.keys(PLAYER_ESTIMATE_MODE_GAMES) as PlayerEstimateMode[];

function PlayerEstimateButton({ sources }: { sources: readonly EstimateSource[] }) {
  const { t } = useTranslation();
  const engines = useAtomValue(enginesAtom);
  const [mode, setMode] = useState<PlayerEstimateMode>(() => loadPlayerEstimateMode());
  const [estimating, setEstimating] = useState(false);
  const [estimate, setEstimate] = useState<PerformanceProfile | null>(() =>
    loadPlayerEstimate(sources, PLAYER_ESTIMATE_MODE_GAMES[loadPlayerEstimateMode()]),
  );
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [gamePercent, setGamePercent] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sourceKey = JSON.stringify(sources);
  const maxGames = PLAYER_ESTIMATE_MODE_GAMES[mode];

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [sourceKey, mode],
  );

  async function run() {
    const engine = (engines ?? []).find((e): e is LocalEngine => e.type === "local");
    if (!engine) {
      setEstimateError(t("Home.Personal.EstimateNoEngine"));
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const runId = `player-estimate-${crypto.randomUUID()}`;
    let unlisten: (() => void) | undefined;
    let finished = false;
    events.progressEvent
      .listen(({ payload }) => {
        if (payload.id.startsWith(runId)) setGamePercent(payload.progress);
      })
      .then((stop) => {
        if (finished) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    setEstimating(true);
    setEstimateError(null);
    setProgress(null);
    setGamePercent(null);
    try {
      const settings = (engine.settings ?? []).map((s) => ({
        ...s,
        value: s.value?.toString() ?? "",
      }));
      const result = await estimatePlayerFromDatabase({
        sources,
        engine: { path: engine.path, settings },
        maxGames,
        signal: controller.signal,
        analysisIdPrefix: runId,
        onProgress: (done, total) => {
          setProgress({ done, total });
          setGamePercent(0);
        },
      });
      if (!controller.signal.aborted) {
        setEstimate(result.profile);
        savePlayerEstimate(sources, maxGames, result.profile);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setEstimateError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      finished = true;
      unlisten?.();
      if (abortRef.current === controller) {
        abortRef.current = null;
        setEstimating(false);
        setProgress(null);
        setGamePercent(null);
      }
    }
  }

  function changeMode(value: string) {
    if (!(value in PLAYER_ESTIMATE_MODE_GAMES)) return;
    const next = value as PlayerEstimateMode;
    setMode(next);
    savePlayerEstimateMode(next);
    setEstimate(loadPlayerEstimate(sources, PLAYER_ESTIMATE_MODE_GAMES[next]));
    setEstimateError(null);
  }

  const modeLabels: Record<PlayerEstimateMode, string> = {
    quick: t("Home.Personal.EstimateModeQuick"),
    standard: t("Home.Personal.EstimateModeStandard"),
    accurate: t("Home.Personal.EstimateModeAccurate"),
  };
  const modeHints: Record<PlayerEstimateMode, string> = {
    quick: t("Home.Personal.EstimateModeQuickHint", { games: maxGames }),
    standard: t("Home.Personal.EstimateModeStandardHint", { games: maxGames }),
    accurate: t("Home.Personal.EstimateModeAccurateHint", { games: maxGames }),
  };

  const phaseSummary = estimate
    ? GAME_PHASES.map(
        (phase) =>
          `${t(`Board.Analysis.${phase.charAt(0).toUpperCase()}${phase.slice(1)}`)} ${
            estimate.phases[phase].rating || "—"
          }`,
      ).join(" · ")
    : "";

  return (
    <Stack mt="xs" gap={4}>
      <Group gap="xs" wrap="wrap" align="center">
        <Button size="xs" variant="light" loading={estimating} onClick={() => void run()}>
          {t("Home.Personal.EstimateElo")}
        </Button>
        <SegmentedControl
          size="xs"
          value={mode}
          onChange={changeMode}
          disabled={estimating}
          aria-label={t("Home.Personal.EstimateMode")}
          data={MODES.map((id) => ({ value: id, label: modeLabels[id] }))}
        />
        {estimating && progress && (
          <Text size="xs" c="dimmed">
            {t("Home.Personal.Estimating", progress)}
            {gamePercent !== null ? ` · ${Math.round(gamePercent)}%` : ""}
          </Text>
        )}
      </Group>
      <Text size="xs" c="dimmed">
        {modeHints[mode]}
      </Text>
      {estimate && (
        <Stack gap={2}>
          {estimate.games === 0 ? (
            <Text size="xs" c="dimmed">
              {t("Home.Personal.EstimateNoGames")}
            </Text>
          ) : (
            <>
              <Tooltip
                label={t("Home.Personal.EstimateAggregateDesc")}
                multiline
                w="min(22rem, calc(100vw - 2rem))"
                withArrow
              >
                <Text size="xs" style={{ cursor: "help" }}>
                  {t("Home.Personal.EstimateAggregate")}{" "}
                  {estimate.rating > 0 ? `${estimate.rating} Elo` : "—"}
                  {estimate.rating > 0 && estimate.interval
                    ? ` (${t("Home.Personal.EstimateInterval")} ${estimate.interval[0]}–${estimate.interval[1]})`
                    : ""}
                  {estimate.rating > 0 && estimate.rating < 1200
                    ? ` · ${t("Home.Personal.EstimateBelowRange")}`
                    : ""}
                </Text>
              </Tooltip>
              <Text size="xs" c="dimmed">
                {t("Home.Personal.EstimateSummary", {
                  games: estimate.games,
                  decisions: estimate.decisions,
                })}{" "}
                · {phaseSummary}
              </Text>
            </>
          )}
        </Stack>
      )}
      {estimateError && (
        <Text size="xs" c="red">
          {estimateError}
        </Text>
      )}
    </Stack>
  );
}

export default PlayerEstimateButton;
