import {
  Badge,
  ThemeIcon,
  Tooltip,
  Button,
  Group,
  Paper,
  Progress,
  ScrollArea,
  SimpleGrid,
  Stack,
  Table,
  Text,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconBook,
  IconCircleCheck,
  IconCircleX,
  IconExclamationMark,
  IconRosetteDiscountCheck,
  IconSparkles,
  IconThumbUp,
  IconRefresh,
  IconZoomCheck,
} from "@tabler/icons-react";
import type { Color } from "chessops";
import equal from "fast-deep-equal";
import { useAtom, useAtomValue } from "jotai";
import { memo, useCallback, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { commands } from "@/bindings";
import EvalChart from "@/components/common/EvalChart";
import ProgressButton from "@/components/common/ProgressButton";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { activeTabAtom, currentReportModalOpenAtom } from "@/state/atoms";
import { ANNOTATION_INFO } from "@/utils/annotation";
import { getGameStats, getMainLine } from "@/utils/chess";

import { QUALITY_INFO } from "@/utils/classification";
import { GAME_PHASES } from "@/utils/phase";
import type { PerformanceProfile } from "@/utils/performance";
import ReportModal from "./ReportModal";

function ReportPanel() {
  const { t } = useTranslation();

  const activeTab = useAtomValue(activeTabAtom);

  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const headers = useStore(store, (s) => s.headers);
  const [reportingMode, setReportingMode] = useAtom(currentReportModalOpenAtom);

  const inProgress = useStore(store, (s) => s.report.inProgress);
  const setInProgress = useStore(store, (s) => s.setReportInProgress);

  const stats = useMemo(() => getGameStats(root, headers), [root, headers]);

  const hasMoves = stats.totalMoves > 0;
  const hasScores = stats.evaluatedMoves > 0;
  const compact = hasScores && !inProgress;
  const action =
    hasScores && stats.evaluatedMoves === stats.totalMoves
      ? t("Board.Analysis.Regenerate")
      : t("Board.Analysis.GenerateReport");
  const hasAnnotations =
    Object.values(stats.whiteAnnotations).some(Boolean) ||
    Object.values(stats.blackAnnotations).some(Boolean) ||
    stats.whiteBook > 0 ||
    stats.blackBook > 0 ||
    Object.values(stats.positiveMoveCounts).some((counts) => Object.values(counts).some(Boolean));

  const handleCancel = useCallback(() => {
    commands.cancelAnalysis(`report_${activeTab}`);
  }, [activeTab]);

  const openReportingMode = useCallback(() => {
    setReportingMode(true);
  }, [setReportingMode]);

  const closeReportingMode = useCallback(() => {
    setReportingMode(false);
  }, [setReportingMode]);

  return (
    <ScrollArea offsetScrollbars>
      <ReportModal
        tab={activeTab!}
        initialFen={root.fen}
        moves={getMainLine(root)}
        reportingMode={reportingMode}
        closeReportingMode={closeReportingMode}
        setInProgress={setInProgress}
      />
      <Stack mb="lg" gap="xs" mr="xs">
        <Group justify="space-between" gap={4}>
          {compact && (
            <Text size="xs" c="dimmed">
              {t("Board.Analysis.Coverage", {
                evaluated: stats.evaluatedMoves,
                total: stats.totalMoves,
              })}
            </Text>
          )}
          <div style={{ width: compact ? "auto" : "100%" }}>
            <ProgressButton
              compact={compact}
              id={`report_${activeTab}`}
              redoable
              disabled={!hasMoves}
              leftIcon={compact ? <IconRefresh size={14} /> : <IconZoomCheck size={14} />}
              onClick={openReportingMode}
              onCancel={handleCancel}
              initInstalled={false}
              labels={{
                action,
                completed: action,
                inProgress: t("Board.Analysis.GeneratingReport"),
              }}
              inProgress={inProgress}
              setInProgress={setInProgress}
            />
          </div>
        </Group>
        {hasScores && (
          <SimpleGrid cols={2} spacing="xs">
            {(["white", "black"] as const).map((side) => (
              <AccuracyCard
                key={side}
                side={side}
                accuracy={stats[`${side}Accuracy`]}
                cpl={stats[`${side}CPL`]}
                elo={stats[`${side}EstimatedRating`]}
                profile={stats[`${side}PerformanceProfile`]}
              />
            ))}
          </SimpleGrid>
        )}

        <PhaseAccuracy stats={stats.phaseAccuracy} />

        {hasScores || inProgress ? (
          <Paper withBorder p="sm">
            <EvalChart phases={stats.phases} isAnalysing={inProgress} />
          </Paper>
        ) : (
          <Paper withBorder p="lg">
            <Stack align="center" gap="xs" c="dimmed">
              <IconZoomCheck size={32} aria-hidden />
              <Text size="sm" ta="center">
                {t("Board.Analysis.ReportHint")}
              </Text>
            </Stack>
          </Paper>
        )}

        {(hasScores || hasAnnotations) && <GameStats {...stats} />}
      </Stack>
    </ScrollArea>
  );
}

type Stats = ReturnType<typeof getGameStats>;
function PhaseAccuracy({ stats }: { stats: Stats["phaseAccuracy"] }) {
  const { t } = useTranslation();
  if (!GAME_PHASES.some((phase) => stats[phase].white || stats[phase].black)) return null;
  const phaseLabels = {
    opening: t("Board.Analysis.Opening"),
    middlegame: t("Board.Analysis.Middlegame"),
    endgame: t("Board.Analysis.Endgame"),
  };

  return (
    <Paper withBorder p="xs">
      <Text size="sm" fw={600} px="xs">
        {t("Board.Analysis.PhaseAccuracy")}
      </Text>
      <Table verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col" aria-label={t("Board.Analysis.Phase")} />
            <Table.Th scope="col">{t("Common.WHITE")}</Table.Th>
            <Table.Th scope="col">{t("Common.BLACK")}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {GAME_PHASES.map((phase) => (
            <Table.Tr key={phase}>
              <Table.Th scope="row" fw={500}>
                {phaseLabels[phase]}
              </Table.Th>
              <Table.Td>
                <PhaseGrade value={stats[phase].white} />
              </Table.Td>
              <Table.Td>
                <PhaseGrade value={stats[phase].black} />
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}

const PHASE_GRADES = [
  { minimum: 98, quality: "brilliant", Icon: IconSparkles },
  { minimum: 95, quality: "great", Icon: IconExclamationMark },
  { minimum: 90, quality: "excellent", Icon: IconCircleCheck },
  { minimum: 80, quality: "good", Icon: IconThumbUp },
  { minimum: 65, quality: "inaccuracy", Icon: IconAlertCircle },
  { minimum: 50, quality: "mistake", Icon: IconAlertTriangle },
] as const;

function PhaseGrade({ value }: { value: Stats["phaseAccuracy"]["opening"]["white"] }) {
  const { t, i18n } = useTranslation();
  if (!value || !Number.isFinite(value.accuracy))
    return (
      <Text span c="dimmed" aria-label={t("Board.Analysis.NotAnalysed")}>
        —
      </Text>
    );

  const { accuracy, moves } = value;
  const rounded = Math.round(accuracy * 10) / 10;
  const { quality, Icon } = PHASE_GRADES.find(({ minimum }) => rounded >= minimum) ?? {
    quality: "blunder",
    Icon: IconCircleX,
  };
  const { color, translationKey } = QUALITY_INFO[quality];
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(rounded / 100);
  const label = `${t(`Annotate.${translationKey}`)} · ${t("Board.Analysis.PhaseMoves", { count: moves })}`;

  return (
    <Tooltip label={label} withArrow events={{ hover: true, focus: true, touch: true }}>
      <Group gap={5} wrap="nowrap" tabIndex={0} aria-label={`${percent} · ${label}`}>
        <ThemeIcon size="xs" radius="xl" variant="light" color={color} aria-hidden="true">
          <Icon size={12} />
        </ThemeIcon>
        <Text span size="sm" style={{ fontVariantNumeric: "tabular-nums" }}>
          {percent}
        </Text>
      </Group>
    </Tooltip>
  );
}

const POSITIVE_MOVE_ROWS = [
  { quality: "best", Icon: IconRosetteDiscountCheck },
  { quality: "excellent", Icon: IconCircleCheck },
  { quality: "good", Icon: IconThumbUp },
] as const;

type MoveCounts = Pick<
  Stats,
  "whiteAnnotations" | "blackAnnotations" | "whiteBook" | "blackBook" | "positiveMoveCounts"
>;

const GameStats = memo(
  function GameStats({
    whiteAnnotations,
    blackAnnotations,
    whiteBook,
    blackBook,
    positiveMoveCounts,
  }: MoveCounts) {
    const { t } = useTranslation();
    const store = useContext(TreeStateContext)!;
    const goToAnnotation = useStore(store, (s) => s.goToAnnotation);

    const annotationRow = (annotation: keyof Stats["whiteAnnotations"]) => {
      const { color, name, translationKey } = ANNOTATION_INFO[annotation];
      const label =
        annotation === "!"
          ? t("Annotate.Great")
          : translationKey
            ? t(`Annotate.${translationKey}`)
            : name;
      return (
        <MoveCountRow
          key={annotation}
          icon={annotation}
          label={label}
          color={color}
          white={whiteAnnotations[annotation]}
          black={blackAnnotations[annotation]}
          onNavigate={(color) => goToAnnotation(annotation, color)}
        />
      );
    };

    return (
      <Paper withBorder px="xs" py={4}>
        <Table
          verticalSpacing={3}
          horizontalSpacing={4}
          aria-label={t("Board.Analysis.MoveQuality")}
        >
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t("Board.Analysis.MoveQuality")}</Table.Th>
              <Table.Th ta="center" w="23%">
                {t("Common.WHITE")}
              </Table.Th>
              <Table.Th ta="center" w="23%">
                {t("Common.BLACK")}
              </Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            <MoveCountRow
              icon={<IconBook size="1rem" aria-hidden="true" />}
              label={t("Annotate.Book")}
              color={QUALITY_INFO.book.color}
              white={whiteBook}
              black={blackBook}
            />
            {annotationRow("!!")}
            {annotationRow("!")}
            {POSITIVE_MOVE_ROWS.map(({ quality, Icon }) => {
              const { color, translationKey } = QUALITY_INFO[quality];
              return (
                <MoveCountRow
                  key={quality}
                  icon={<Icon size="1rem" aria-hidden="true" />}
                  label={t(`Annotate.${translationKey}`)}
                  color={color}
                  white={positiveMoveCounts.white[quality]}
                  black={positiveMoveCounts.black[quality]}
                />
              );
            })}
            {(["!?", "?!", "?", "??", "⊗"] as const).map(annotationRow)}
          </Table.Tbody>
        </Table>
      </Paper>
    );
  },
  (prev, next) =>
    equal(prev.whiteAnnotations, next.whiteAnnotations) &&
    equal(prev.blackAnnotations, next.blackAnnotations) &&
    prev.whiteBook === next.whiteBook &&
    prev.blackBook === next.blackBook &&
    equal(prev.positiveMoveCounts, next.positiveMoveCounts),
);

function MoveCountRow({
  icon,
  label,
  color,
  white,
  black,
  onNavigate,
}: {
  icon: React.ReactNode;
  label: string;
  color?: string;
  white: number;
  black: number;
  onNavigate?: (side: Color) => void;
}) {
  const { t } = useTranslation();
  const active = white + black > 0;
  return (
    <Table.Tr>
      <Table.Th scope="row">
        <Group gap="xs" wrap="nowrap">
          <Badge
            variant="light"
            color={active ? color : "gray"}
            w={32}
            px={0}
            style={{ flexShrink: 0 }}
            aria-hidden
          >
            {icon}
          </Badge>
          <Text size="sm" c={active ? undefined : "dimmed"} style={{ overflowWrap: "anywhere" }}>
            {label}
          </Text>
        </Group>
      </Table.Th>
      {(["white", "black"] as const).map((side) => {
        const count = side === "white" ? white : black;
        const player = side === "white" ? t("Common.WHITE") : t("Common.BLACK");
        return (
          <Table.Td key={side} ta="center">
            {count && onNavigate ? (
              <Button
                size="xs"
                variant="light"
                color={color}
                fullWidth
                px={0}
                c="var(--mantine-color-text)"
                aria-label={`${player}, ${label}, ${count}`}
                onClick={() => onNavigate(side)}
              >
                {count}
              </Button>
            ) : (
              <Text size="sm" c={count ? undefined : "dimmed"} lh="1.875rem">
                {count}
              </Text>
            )}
          </Table.Td>
        );
      })}
    </Table.Tr>
  );
}

export function AccuracyCard({
  side,
  cpl,
  accuracy,
  elo,
  profile,
}: {
  side: Color;
  cpl: number;
  accuracy: number | null;
  elo: number;
  profile: PerformanceProfile;
}) {
  const { t } = useTranslation();
  const player = side === "white" ? t("Common.WHITE") : t("Common.BLACK");
  const phases = GAME_PHASES.map((phase) => ({
    label: t(`Board.Analysis.${phase.charAt(0).toUpperCase()}${phase.slice(1)}`),
    rating: profile.phases[phase].rating,
  }));
  return (
    <Paper withBorder p="xs">
      <Stack gap={4}>
        <Group gap={6}>
          <span
            aria-hidden
            style={{
              background: side,
              border: "1px solid var(--mantine-color-gray-6)",
              width: 12,
              height: 12,
              borderRadius: "50%",
            }}
          />
          <Text size="sm" fw={600}>
            {player}
          </Text>
        </Group>
        {accuracy !== null && Number.isFinite(accuracy) ? (
          <>
            <Group gap={4} align="baseline">
              <Text size="lg" fw={700} lh={1}>
                {accuracy.toFixed(1)}%
              </Text>
              <Text size="xs" c="dimmed">
                {t("Board.Analysis.Accuracy")}
              </Text>
            </Group>
            <Progress
              size="xs"
              value={accuracy}
              aria-label={`${player} ${t("Board.Analysis.Accuracy")}`}
            />
            <Text size="xs" c="dimmed">
              {cpl.toFixed(1)} ACPL
            </Text>
            <Tooltip
              label={t("Board.Analysis.EstimatedRating.Desc")}
              multiline
              w="min(18rem, calc(100vw - 2rem))"
              withArrow
            >
              <Text fz="xs" c="dimmed" lh="normal" style={{ cursor: "help" }}>
                {t("Board.Analysis.PerformanceRating")}{" "}
                {elo > 0 ? t("Board.Analysis.EstimatedRating", { elo }) : "—"}
                {elo > 0 && elo < 1200 ? ` · ${t("Board.Analysis.BelowRange")}` : ""}
              </Text>
            </Tooltip>
            <Text fz="xs" c="dimmed" lh="normal">
              {phases
                .map((phase) => `${phase.label} ${phase.rating > 0 ? phase.rating : "—"}`)
                .join(" · ")}
            </Text>
          </>
        ) : (
          <Text size="sm" c="dimmed">
            {t("Board.Analysis.InsufficientData")}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
export default ReportPanel;
