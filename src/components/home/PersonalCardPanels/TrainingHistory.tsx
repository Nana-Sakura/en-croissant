import { Paper, Stack, Table, Text, Title } from "@mantine/core";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { trainingHistoryAtom } from "@/state/trainingHistory";

export default function TrainingHistory({ scope }: { scope: string }) {
  const { t, i18n } = useTranslation();
  const entries = useAtomValue(trainingHistoryAtom).filter((entry) => entry.scope === scope);
  if (!entries.length) return null;

  const dateFormat = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: "medium" });
  const percentFormat = new Intl.NumberFormat(i18n.resolvedLanguage, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  function rate(hits: number, total: number) {
    return t("Home.Training.TimingRate", {
      hits,
      total,
      percent: percentFormat.format(hits / total),
    });
  }

  return (
    <Paper p="sm" withBorder>
      <Stack gap="xs">
        <Title order={4}>{t("Home.Training.History")}</Title>
        <Text size="xs" c="dimmed">
          {t("Home.Training.HistoryDescription")}
        </Text>
        <Table.ScrollContainer minWidth={500} maxHeight={320}>
          <Table fz="sm" stickyHeader aria-label={t("Home.Training.History")}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("Common.Date")}</Table.Th>
                <Table.Th>{t("Common.Engine")}</Table.Th>
                <Table.Th>{t("Home.Training.HistoryGames")}</Table.Th>
                <Table.Th>{t("Home.Training.TimingBest")}</Table.Th>
                <Table.Th>{t("Home.Training.NearBest")}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {entries.map((entry) => (
                <Table.Tr
                  key={JSON.stringify([entry.analyzedAt, entry.engineId, entry.engineVersion])}
                >
                  <Table.Th scope="row">{dateFormat.format(entry.analyzedAt)}</Table.Th>
                  <Table.Td>
                    {[entry.engineName, entry.engineVersion].filter(Boolean).join(" · ")}
                    {!entry.sampling && ` · ${t("Home.Training.LegacySampling")}`}
                  </Table.Td>
                  <Table.Td>{entry.games}</Table.Td>
                  <Table.Td>{rate(entry.best, entry.screened)}</Table.Td>
                  <Table.Td>{rate(entry.nearBest, entry.screened)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Stack>
    </Paper>
  );
}
