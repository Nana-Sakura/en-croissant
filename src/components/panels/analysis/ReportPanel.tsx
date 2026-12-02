import {
  Grid,
  Group,
  Paper,
  ScrollArea,
  Stack,
  Table,
  Text,
  ThemeIcon,
  Tooltip,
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
  IconZoomCheck,
} from "@tabler/icons-react";
import type { Color } from "chessops";
import cx from "clsx";
import equal from "fast-deep-equal";
import { useAtom, useAtomValue } from "jotai";
import React, { memo, useCallback, useContext, useMemo } from "react";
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
import classes from "./AnalysisPanel.module.css";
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
      <Stack mb="lg" gap="0.4rem" mr="xs">
        <ProgressButton
          id={`report_${activeTab}`}
          redoable
          disabled={root.children.length === 0}
          leftIcon={<IconZoomCheck size="0.875rem" />}
          onClick={openReportingMode}
          onCancel={handleCancel}
          initInstalled={false}
          labels={{
            action: t("Board.Analysis.GenerateReport"),
            completed: t("Board.Analysis.ReportGenerated"),
            inProgress: t("Board.Analysis.GeneratingReport"),
          }}
          inProgress={inProgress}
          setInProgress={setInProgress}
        />

        {stats.whiteAccuracy > 0 && stats.blackAccuracy > 0 && (
          <Group grow>
            <AccuracyCard
              color={t("Common.WHITE")}
              accuracy={stats.whiteAccuracy}
              cpl={stats.whiteCPL}
              elo={stats.whiteEstimatedRating}
            />
            <AccuracyCard
              color={t("Common.BLACK")}
              accuracy={stats.blackAccuracy}
              cpl={stats.blackCPL}
              elo={stats.blackEstimatedRating}
            />
          </Group>
        )}

        <PhaseAccuracy stats={stats.phaseAccuracy} />

        <Paper withBorder p="md">
          <EvalChart
            phases={stats.phases}
            isAnalysing={inProgress}
            startAnalysis={openReportingMode}
          />
        </Paper>

        <GameStats {...stats} />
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
      <Paper withBorder>
        <Grid columns={12} align="center" p="md">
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
        </Grid>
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
  return (
    <>
      <Grid.Col
        className={cx(white > 0 && onNavigate && classes.label)}
        span={3}
        ta="center"
        c={white > 0 ? color : undefined}
        onClick={white > 0 && onNavigate ? () => onNavigate("white") : undefined}
      >
        {white}
      </Grid.Col>
      <Grid.Col span={2} ta="center" fw="bold" c={white + black > 0 ? color : undefined}>
        {icon}
      </Grid.Col>
      <Grid.Col span={4} c={white + black > 0 ? color : undefined}>
        {label}
      </Grid.Col>
      <Grid.Col
        className={cx(black > 0 && onNavigate && classes.label)}
        span={3}
        ta="center"
        c={black > 0 ? color : undefined}
        onClick={black > 0 && onNavigate ? () => onNavigate("black") : undefined}
      >
        {black}
      </Grid.Col>
    </>
  );
}

function AccuracyCard({
  color,
  cpl,
  accuracy,
  elo,
}: {
  color: string;
  cpl: number;
  accuracy: number;
  elo: number;
}) {
  const { t } = useTranslation();

  return (
    <Paper withBorder p="xs">
      <Group justify="space-between">
        <Stack gap={0} align="start">
          <Text c="dimmed">{color}</Text>
          <Text fz="sm">{cpl.toFixed(1)} ACPL</Text>
        </Stack>
        <Stack gap={0} align="center">
          <Text fz="xl" lh="normal">
            {accuracy.toFixed(1)}%
          </Text>
          <Text fz="sm" c="dimmed" lh="normal">
            {t("Board.Analysis.Accuracy")}
          </Text>
          {elo > 0 && (
            <Tooltip
              label={t("Board.Analysis.EstimatedRating.Desc")}
              multiline
              w="min(18rem, calc(100vw - 2rem))"
              withArrow
            >
              <Text fz="xs" c="dimmed" lh="normal" style={{ cursor: "help" }}>
                {t("Board.Analysis.PerformanceRating")}{" "}
                {t("Board.Analysis.EstimatedRating", { elo })}
              </Text>
            </Tooltip>
          )}
        </Stack>
      </Group>
    </Paper>
  );
}
export default ReportPanel;
