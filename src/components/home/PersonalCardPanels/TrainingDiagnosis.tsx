import {
  Alert,
  Badge,
  Button,
  Group,
  Paper,
  Progress,
  Select,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { openUrl } from "@tauri-apps/plugin-opener";
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { commands, type TrainingAnalysis, type TrainingOpening } from "@/bindings";
import { useProgress } from "@/hooks/useProgress";
import { enginesAtom } from "@/state/atoms";
import { recordTrainingHistoryAtom } from "@/state/trainingHistory";
import type { LocalEngine } from "@/utils/engines";
import { GAME_PHASES, type GamePhase, phaseAtPly } from "@/utils/phase";
import { practiceThemes, trainingPractice } from "@/utils/trainingPractice";
import {
  formatMoveNumber,
  isSupplemental,
  type loadTrainingReview,
  preferOpeningDeparture,
  primaryTrainingStats,
  type ReviewEntry,
  type TrainingTimingGroup,
  trainingTimingGroup,
} from "@/utils/trainingReview";
import TrainingProfile from "./TrainingProfile";
import TrainingRecommendations, { type ReviewedTrainingMove } from "./TrainingRecommendations";

type Samples = Awaited<ReturnType<typeof loadTrainingReview>>["samples"];
type FindingOrder = "loss" | "thinkTime" | "recent";
type TimingFilter = TrainingTimingGroup | "all";
type PhaseFilter = GamePhase | "all";
type MoveCounts = { total: number; best: number; nearBest: number };
const TIMING_GROUPS: TrainingTimingGroup[] = [
  "longThink",
  "quick",
  "pressure",
  "ordinary",
  "untimed",
];
type Props = {
  samples: Samples;
  scope: string;
  openingMove: string | null;
  openMove: (entry: ReviewEntry, options?: { beforeMove: boolean }) => Promise<void>;
};

const engineChoiceAtom = atom("");
type SavedTrainingReport = { key: string; savedAt: number; report: TrainingAnalysis };
const reportsAtom = atomWithStorage<SavedTrainingReport[]>("training-reports-v1", [], undefined, {
  getOnInit: true,
});
const CACHE_LIMIT = 4;
export default function TrainingDiagnosis(props: Props) {
  const { t } = useTranslation();
  const engines = useAtomValue(enginesAtom);
  const [engineId, setEngineId] = useAtom(engineChoiceAtom);
  const local = (engines ?? []).filter((engine): engine is LocalEngine => engine.type === "local");
  const engine =
    local.find(({ id }) => id === engineId) ?? local.find(({ enabled }) => enabled) ?? local[0];
  const { samples, scope } = props;
  const openingInput = useMemo(() => samples.map(({ input }) => input.moves), [samples]);
  const {
    data: openings,
    error: openingError,
    isLoading: loadingOpenings,
  } = useSWRImmutable(
    openingInput.length ? (["training-openings-v1", openingInput] as const) : null,
    ([, games]) => commands.inspectTrainingOpenings(games),
    { shouldRetryOnError: false },
  );
  const diagnosisSamples = useMemo(
    () =>
      samples.map((sample, index) =>
        preferOpeningDeparture(sample, openings?.[index]?.departurePly, sample.preferBookDeparture),
      ),
    [openings, samples],
  );
  const cacheKey = useMemo(
    () =>
      JSON.stringify([
        scope,
        engine?.id,
        engine?.path,
        engine?.version,
        // Invalidate when either the search policy or the requested game data changes.
        "30k/120k/36+6+losses/90s/v7",
        diagnosisSamples.map(({ input, review }) => [review.database, review.game, input]),
      ]),
    [scope, engine?.id, engine?.path, engine?.version, diagnosisSamples],
  );

  if (!samples.length) return null;
  return (
    <>
      <TrainingProfile
        samples={samples}
        openings={openings}
        openingUnavailable={Boolean(openingError)}
        openingMove={props.openingMove}
        openMove={props.openMove}
      />
      <Paper p="sm" withBorder>
        <Stack gap="sm">
          <Title order={4}>{t("Home.Training.KeyPositions")}</Title>
          <Text size="sm" c="dimmed">
            {t("Home.Training.SampleDescription")}
          </Text>
          {engine ? (
            <DiagnosisRun
              key={cacheKey}
              {...props}
              samples={diagnosisSamples}
              cacheKey={cacheKey}
              engine={engine}
              engines={local}
              selectEngine={setEngineId}
              openings={openings}
              loadingOpenings={loadingOpenings}
            />
          ) : (
            <Text size="sm" c="dimmed">
              {t("Home.Training.LocalEngineRequired")}
            </Text>
          )}
        </Stack>
      </Paper>
    </>
  );
}

function TrainingProgress({ id }: { id: string }) {
  const { t } = useTranslation();
  const { progress } = useProgress(id);
  return (
    <Progress value={progress * 100} animated aria-label={t("Home.Training.AnalyzingPositions")} />
  );
}

function DiagnosisRun({
  samples,
  scope,
  cacheKey,
  engine,
  engines,
  selectEngine,
  openingMove,
  openMove,
  openings,
  loadingOpenings,
}: Props & {
  cacheKey: string;
  engine: LocalEngine;
  engines: LocalEngine[];
  selectEngine: (id: string) => void;
  openings?: (TrainingOpening | null)[];
  loadingOpenings: boolean;
}) {
  const { t, i18n } = useTranslation();
  const statusLabels = {
    cancelled: t("Home.Training.Cancelled"),
    timeLimit: t("Home.Training.TimeLimit"),
    engineError: t("Home.Training.EngineError"),
  };
  const timingLabels = {
    longThink: t("Home.Training.LongThinkSample"),
    quick: t("Home.Training.QuickSample"),
    pressure: t("Home.Training.PressureSample"),
    ordinary: t("Home.Training.OtherTimedSample"),
    untimed: t("Home.Training.UntimedSample"),
  };
  const phaseLabels: Record<GamePhase, string> = {
    opening: t("Home.Training.PhaseOpening"),
    middlegame: t("Home.Training.PhaseMiddlegame"),
    endgame: t("Home.Training.PhaseEndgame"),
  };
  const [reports, setReports] = useAtom(reportsAtom);
  const recordHistory = useSetAtom(recordTrainingHistoryAtom);
  const savedReport = reports.find((entry) => entry.key === cacheKey);
  const [emptyResult, setEmptyResult] = useState<TrainingAnalysis>();
  const report = savedReport?.report ?? emptyResult;
  const [findingOrder, setFindingOrder] = useState<FindingOrder>("loss");
  const [timingFilter, setTimingFilter] = useState<TimingFilter>("all");
  const [phaseFilter, setPhaseFilter] = useState<PhaseFilter>("all");
  const [runId, setRunId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [failed, setFailed] = useState(false);
  const activeRun = useRef<string | null>(null);
  const total = samples.reduce((count, sample) => count + sample.input.candidates.length, 0);
  const elapsedFormat = new Intl.NumberFormat(i18n.resolvedLanguage, {
    style: "unit",
    unit: "second",
    maximumFractionDigits: 1,
  });
  const lossFormat = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 });
  const percentFormat = new Intl.NumberFormat(i18n.resolvedLanguage, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const rates = primaryTrainingStats(samples, report?.screenedMoves ?? []);
  const timingStats = new Map<TrainingTimingGroup, MoveCounts>();
  const phaseStats = new Map<GamePhase, MoveCounts>();
  for (const { gameIndex, ply, quality } of rates.moves) {
    const sample = samples[gameIndex];
    const move = sample?.review.decisions.find((decision) => decision.ply === ply);
    if (!sample || !move) continue;
    const group = trainingTimingGroup(move.timing, sample.review.initial);
    const phase = phaseAtPly(sample.phases, ply);
    function addCount<K>(stats: Map<K, MoveCounts>, key: K) {
      const counts = stats.get(key) ?? { total: 0, best: 0, nearBest: 0 };
      counts.total++;
      if (quality === "best") counts.best++;
      if (quality !== "other") counts.nearBest++;
      stats.set(key, counts);
    }
    addCount(timingStats, group);
    addCount(phaseStats, phase);
  }
  function formatRate(hits: number, total: number) {
    return t("Home.Training.TimingRate", {
      hits,
      total,
      percent: percentFormat.format(hits / total),
    });
  }
  const findings = (report?.findings ?? []).flatMap<ReviewedTrainingMove>((finding) => {
    const sample = samples[finding.gameIndex];
    const move = sample?.review.decisions.find(({ ply }) => ply === finding.ply);
    if (!sample || !move) return [];
    const { game, color, identity, database } = sample.review;
    const group = trainingTimingGroup(move.timing, sample.review.initial);
    const phase = phaseAtPly(sample.phases, finding.ply);
    return [
      {
        finding,
        group,
        phase,
        practice: trainingPractice(sample.input.moves, finding, phase === "endgame"),
        bookDeparture: openings?.[finding.gameIndex]?.departurePly === finding.ply,
        entry: { game, color, identity, database, move },
      },
    ];
  });
  // Risk-selected reviews remain filterable even when no primary samples
  // contributed to that phase or timing group.
  const timingGroups = new Set(findings.map((item) => item.group));
  const phases = new Set(findings.map((item) => item.phase));
  const activeTimingFilter =
    timingFilter !== "all" && timingGroups.has(timingFilter) ? timingFilter : "all";
  const activePhaseFilter = phaseFilter !== "all" && phases.has(phaseFilter) ? phaseFilter : "all";
  const visibleFindings = findings
    .filter(
      ({ group, phase }) =>
        (activeTimingFilter === "all" || activeTimingFilter === group) &&
        (activePhaseFilter === "all" || activePhaseFilter === phase),
    )
    .sort((a, b) => {
      // Samples are already in reverse chronological game order.
      const gameOrder = a.finding.gameIndex - b.finding.gameIndex || a.finding.ply - b.finding.ply;
      if (findingOrder === "loss") return b.finding.loss - a.finding.loss || gameOrder;
      if (findingOrder === "thinkTime") {
        return (
          (b.entry.move.timing?.elapsed ?? -1) - (a.entry.move.timing?.elapsed ?? -1) || gameOrder
        );
      }
      return gameOrder;
    });

  useEffect(
    () => () => {
      const id = activeRun.current;
      activeRun.current = null;
      if (id) void commands.cancelAnalysis(id).catch(() => undefined);
    },
    [],
  );

  async function analyze() {
    if (activeRun.current || loadingOpenings) return;
    const id = `training_${crypto.randomUUID()}`;
    activeRun.current = id;
    setRunId(id);
    setFailed(false);
    try {
      const result = await commands.analyzeTrainingPositions(
        id,
        engine.path,
        samples.map(({ input }) => input),
        savedReport?.report.status !== "complete",
      );
      if (result.status === "error") throw new Error(result.error);
      const next = result.data;
      const stillCurrent = activeRun.current === id;
      const savedAt = Date.now();
      if (next.status === "complete" || next.screened > 0) {
        setReports((previous) => {
          const existing = previous.find(({ key }) => key === cacheKey)?.report;
          if (existing?.status === "complete" && (!stillCurrent || next.status !== "complete")) {
            return previous;
          }
          if (
            existing &&
            next.status !== "complete" &&
            (existing.reviewed > next.reviewed ||
              (existing.reviewed === next.reviewed && existing.screened > next.screened))
          )
            return previous;
          return [
            { key: cacheKey, savedAt, report: next },
            ...previous.filter(({ key }) => key !== cacheKey),
          ].slice(0, CACHE_LIMIT);
        });
      } else if (stillCurrent && !savedReport) {
        setEmptyResult(next);
      }
      const primary = primaryTrainingStats(samples, next.screenedMoves);
      if (stillCurrent && next.status === "complete" && primary.moves.length > 0) {
        recordHistory({
          scope,
          analyzedAt: savedAt,
          engineId: engine.id,
          engineName: engine.name,
          engineVersion: engine.version,
          sampling: "primary",
          games: primary.games,
          screened: primary.moves.length,
          best: primary.best,
          nearBest: primary.nearBest,
        });
      }
    } catch {
      if (activeRun.current === id) setFailed(true);
    } finally {
      if (activeRun.current === id) {
        activeRun.current = null;
        setRunId(null);
        setCancelling(false);
      }
      void commands.clearProgress(id).catch(() => undefined);
    }
  }

  async function cancel() {
    if (!runId) return;
    setCancelling(true);
    try {
      const result = await commands.cancelAnalysis(runId);
      if (result.status === "error") setCancelling(false);
    } catch {
      setCancelling(false);
    }
  }

  return (
    <>
      <Group align="end" gap="sm">
        <Select
          label={t("Common.Engine")}
          data={engines.map(({ id, name }) => ({ value: id, label: name }))}
          value={engine.id}
          allowDeselect={false}
          disabled={runId !== null}
          onChange={(id) => id && selectEngine(id)}
        />
        {runId ? (
          <Button variant="default" loading={cancelling} onClick={() => void cancel()}>
            {t("Common.Cancel")}
          </Button>
        ) : (
          <Button loading={loadingOpenings} onClick={() => void analyze()}>
            {t(
              savedReport?.report.status === "complete"
                ? "Home.Training.AnalyzeAgain"
                : savedReport
                  ? "Home.Training.ResumeAnalysis"
                  : "Home.Training.AnalyzePositions",
            )}
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {t("Home.Training.SampleCount", { positions: total, games: samples.length })}
      </Text>
      {savedReport && !runId && (
        <Text size="xs" c="dimmed">
          {t("Home.Training.SavedReport", {
            date: new Intl.DateTimeFormat(i18n.resolvedLanguage, {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(savedReport.savedAt),
          })}
        </Text>
      )}
      {runId && <TrainingProgress id={runId} />}
      {failed && <Alert color="orange">{t("Home.Training.EngineError")}</Alert>}
      {report && !runId && (
        <>
          {report.status !== "complete" && (
            <Alert color="orange">{statusLabels[report.status]}</Alert>
          )}
          <Text size="sm" c="dimmed">
            {t("Home.Training.AnalysisCoverage", {
              screened: report.screened,
              total,
              games: report.screenedGames,
              reviewed: report.reviewed,
              shortlisted: report.shortlisted,
            })}
          </Text>
          {!!report.reusedSearches && (
            <Text size="xs" c="dimmed">
              {t("Home.Training.ReusedSearches", { searches: report.reusedSearches })}
            </Text>
          )}
          {rates.moves.length > 0 && (
            <Stack gap={4}>
              <Group gap="md">
                <Text size="sm" fw={600}>
                  {t("Home.Training.ScreenedBest", {
                    hits: rates.best,
                    total: rates.moves.length,
                    percent: percentFormat.format(rates.best / rates.moves.length),
                  })}
                </Text>
                <Text size="sm" fw={600}>
                  {t("Home.Training.ScreenedNearBest", {
                    hits: rates.nearBest,
                    total: rates.moves.length,
                    percent: percentFormat.format(rates.nearBest / rates.moves.length),
                  })}
                </Text>
              </Group>
              <Text size="xs" c="dimmed">
                {t("Home.Training.ScreenedAccuracyDescription")}
              </Text>
              <Table.ScrollContainer minWidth={420}>
                <Table fz="sm" aria-label={t("Home.Training.TimingGroup")}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t("Home.Training.TimingGroup")}</Table.Th>
                      <Table.Th>{t("Home.Training.TimingBest")}</Table.Th>
                      <Table.Th>{t("Home.Training.NearBest")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {TIMING_GROUPS.filter(
                      (group) =>
                        (group !== "untimed" && group !== "pressure") || timingStats.has(group),
                    ).map((group) => {
                      const counts = timingStats.get(group);
                      return (
                        <Table.Tr key={group}>
                          <Table.Th scope="row">{timingLabels[group]}</Table.Th>
                          <Table.Td>
                            {counts ? formatRate(counts.best, counts.total) : "—"}
                          </Table.Td>
                          <Table.Td>
                            {counts ? formatRate(counts.nearBest, counts.total) : "—"}
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
              <Text size="xs" c="dimmed">
                {t("Home.Training.TimingGroupDescription")}
              </Text>
              <Table.ScrollContainer minWidth={420}>
                <Table fz="sm" aria-label={t("Home.Training.PhaseGroup")}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t("Home.Training.PhaseGroup")}</Table.Th>
                      <Table.Th>{t("Home.Training.TimingBest")}</Table.Th>
                      <Table.Th>{t("Home.Training.NearBest")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {GAME_PHASES.map((phase) => {
                      const counts = phaseStats.get(phase);
                      return (
                        <Table.Tr key={phase}>
                          <Table.Th scope="row">{phaseLabels[phase]}</Table.Th>
                          <Table.Td>
                            {counts ? formatRate(counts.best, counts.total) : "—"}
                          </Table.Td>
                          <Table.Td>
                            {counts ? formatRate(counts.nearBest, counts.total) : "—"}
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Stack>
          )}
          <TrainingRecommendations
            findings={findings}
            openingMove={openingMove}
            openPosition={(entry) => openMove(entry, { beforeMove: true })}
          />
          {findings.length === 0 && report.status === "complete" && (
            <Text size="sm" c="dimmed">
              {t(report.screened ? "Home.Training.NoFindings" : "Home.Training.NoComparableLines")}
            </Text>
          )}
          {findings.length > 0 && (
            <Group align="end" gap="sm">
              {timingGroups.size > 1 && (
                <Select<TimingFilter>
                  label={t("Home.Training.FilterFindings")}
                  data={[
                    { value: "all", label: t("Home.Training.AllFindings") },
                    ...TIMING_GROUPS.filter((group) => timingGroups.has(group)).map((group) => ({
                      value: group,
                      label: timingLabels[group],
                    })),
                  ]}
                  value={activeTimingFilter}
                  allowDeselect={false}
                  onChange={(group) => group && setTimingFilter(group)}
                />
              )}
              {phases.size > 1 && (
                <Select<PhaseFilter>
                  label={t("Home.Training.FilterPhases")}
                  data={[
                    { value: "all", label: t("Home.Training.AllFindings") },
                    ...GAME_PHASES.filter((phase) => phases.has(phase)).map((phase) => ({
                      value: phase,
                      label: phaseLabels[phase],
                    })),
                  ]}
                  value={activePhaseFilter}
                  allowDeselect={false}
                  onChange={(phase) => phase && setPhaseFilter(phase)}
                />
              )}
              {findings.length > 1 && (
                <Select<FindingOrder>
                  label={t("Home.Training.SortResults")}
                  data={[
                    { value: "loss", label: t("Home.Training.SortLoss") },
                    { value: "thinkTime", label: t("Home.Training.SortThinkTime") },
                    { value: "recent", label: t("Home.Training.SortRecent") },
                  ]}
                  value={findingOrder}
                  allowDeselect={false}
                  onChange={(order) => order && setFindingOrder(order)}
                />
              )}
            </Group>
          )}
          {findings.length > 0 && visibleFindings.length === 0 && (
            <Text size="sm" c="dimmed">
              {t("Home.Training.NoGroupFindings")}
            </Text>
          )}
          {visibleFindings.map(({ finding, group, phase, bookDeparture, entry, practice }) => {
            const { game, identity, move } = entry;
            const notation = `${formatMoveNumber(move.ply)} ${move.san}`;
            const positive = finding.kind === "nearBest";
            const { timing } = move;
            return (
              <Paper key={`${finding.gameIndex}/${finding.ply}`} p="sm" withBorder>
                <Stack gap={4}>
                  <Group justify="space-between" align="start">
                    <Stack gap={4}>
                      <Group gap="xs">
                        <Text fw={600}>{notation}</Text>
                        <Badge color={positive ? "teal" : "orange"} variant="light">
                          {t(positive ? "Home.Training.NearBest" : "Home.Training.Loss", {
                            loss: lossFormat.format(finding.loss),
                          })}
                        </Badge>
                      </Group>
                      <Text size="xs" c="dimmed">
                        {[
                          `${game.white} – ${game.black}`,
                          game.date,
                          timingLabels[group],
                          timing &&
                            `${timing.estimated ? "≈ " : ""}${elapsedFormat.format(timing.elapsed)}`,
                          timing?.clockBefore !== undefined &&
                            t("Home.Training.TimeBefore", {
                              time: elapsedFormat.format(timing.clockBefore),
                            }),
                          timing?.window &&
                            group === "pressure" &&
                            t("Home.Training.PressureLimit", {
                              time: elapsedFormat.format(timing.window.pressure),
                            }),
                          timing?.window &&
                            group !== "pressure" &&
                            timing.window.quick !== null &&
                            t("Home.Training.QuickLimit", {
                              time: elapsedFormat.format(timing.window.quick),
                            }),
                          timing?.window &&
                            group !== "pressure" &&
                            t("Home.Training.LongLimit", {
                              time: elapsedFormat.format(timing.window.long),
                            }),
                          phaseLabels[phase],
                          isSupplemental(samples[finding.gameIndex], move.ply) &&
                            t("Home.Training.Supplement"),
                          bookDeparture && t("Home.Training.FirstBookDeparture"),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </Stack>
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
                  <Text size="sm">
                    {t("Home.Training.BestLine", { line: finding.bestLine.join(" ") })}
                  </Text>
                  {!positive && finding.playedLine.length > 1 && (
                    <Text size="sm">
                      {t("Home.Training.PlayedReply", {
                        line: finding.playedLine.slice(1).join(" "),
                      })}
                    </Text>
                  )}
                  {!positive && (
                    <Group gap="xs">
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        loading={openingMove === identity}
                        disabled={openingMove !== null}
                        onClick={() => void openMove(entry, { beforeMove: true })}
                      >
                        {t("Home.Training.OpenBeforeMove", { move: formatMoveNumber(move.ply) })}
                      </Button>
                    </Group>
                  )}
                  {practice && (
                    <Group gap="xs">
                      <Text size="xs" c="dimmed">
                        {practice === "allowedMateInOne" && t("Home.Training.AllowedMateInOne")}
                        {practice === "missedMateInOne" && t("Home.Training.MissedMateInOne")}
                        {practice === "hangingPiece" && t("Home.Training.HangingPiece")}
                      </Text>
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        onClick={() =>
                          void openUrl(
                            `https://lichess.org/training/${practiceThemes[practice]}`,
                          ).catch(() => {
                            notifications.show({
                              color: "red",
                              message: t("Home.Training.OpenPracticeFailed"),
                            });
                          })
                        }
                      >
                        {practiceThemes[practice] === "mateIn1" &&
                          t("Home.Training.PracticeMateInOne")}
                        {practice === "hangingPiece" && t("Home.Training.PracticeHangingPiece")}
                        {practice === "pawnEndgame" && t("Home.Training.PracticePawnEndgame")}
                        {practice === "rookEndgame" && t("Home.Training.PracticeRookEndgame")}
                        {practice === "endgame" && t("Home.Training.PracticeEndgame")}
                      </Button>
                    </Group>
                  )}
                </Stack>
              </Paper>
            );
          })}
        </>
      )}
    </>
  );
}
