import { MantineProvider } from "@mantine/core";
import i18next from "i18next";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { BestMoves } from "@/bindings";
import Board from "@/components/boards/Board";
import EvalChart from "@/components/common/EvalChart";
import GameNotation from "@/components/common/GameNotation";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import ReportPanel, { AccuracyCard } from "@/components/panels/analysis/ReportPanel";
import AnnotationPanel from "@/components/panels/annotation/AnnotationPanel";
import { useMoveQuality } from "@/hooks/useMoveQuality";
import {
  activeTabAtom,
  engineMovesFamily,
  reportTypeAtom,
  currentShowCommentsAtom,
  currentShowVariationsAtom,
  moveNotationTypeAtom,
  tableViewAtom,
} from "@/state/atoms";
import { createTreeStore } from "@/state/store/tree";
import zh from "@/translation/zh-CN.json";
import { getGameStats, getPGN } from "@/utils/chess";
import { defaultTree, getDisplayedAnnotations } from "@/utils/treeReducer";
import type { PerformanceProfile } from "@/utils/performance";

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: () => {}, configurable: true });
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("@/components/common/ProgressButton", () => ({ default: () => null }));
vi.mock("@mantine/charts", () => ({
  AreaChart: ({
    referenceLines,
  }: {
    referenceLines: { x?: string; strokeDasharray?: string }[];
  }) => (
    <div>
      {referenceLines
        .filter((line) => line.strokeDasharray)
        .map(({ x }) => (
          <span key={x} data-reference={x} />
        ))}
    </div>
  ),
}));
vi.mock("@/state/atoms", async (importOriginal) => {
  const { atom } = await import("jotai");
  const reviewEngine = atom("review-engine");
  return {
    ...(await importOriginal<typeof import("@/state/atoms")>()),
    firstEngineWithLinesFamily: () => reviewEngine,
  };
});
vi.mock("@/components/panels/analysis/ReportModal", () => ({ default: () => null }));
vi.mock("@/components/panels/annotation/AnnotationEditor", () => ({ default: () => null }));

test("the Chinese report renders a grade, percentage, and empty stages", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const store = createTreeStore();
  store.getState().makeMove({ payload: "e4" });
  store.getState().setScore({ value: { type: "cp", value: 15 }, wdl: null });
  store.getInitialState = store.getState;
  const markup = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MantineProvider>
        <TreeStateContext.Provider value={store}>
          <ReportPanel />
        </TreeStateContext.Provider>
      </MantineProvider>
    </I18nextProvider>,
  );
  const container = document.createElement("div");
  container.innerHTML = markup;
  const table = container.querySelector("table")!;
  expect(container.textContent).toContain("已分析 1 / 1 手");
  expect(container.textContent).toContain("数据不足");
  expect(container.textContent).toContain("分阶段精度");
  expect(
    Array.from(table.querySelectorAll('th[scope="row"]'), (heading) => heading.textContent),
  ).toEqual(["开局", "中局", "残局"]);
  expect(table.querySelector('[aria-label="100.0% · 妙着 · 已评估 1 步"] svg')).toBeTruthy();
  expect(Array.from(table.querySelectorAll("td"), (cell) => cell.textContent)).toEqual([
    "100.0%",
    "—",
    "—",
    "—",
    "—",
    "—",
  ]);
});

test("the accuracy card lists only phases with enough evidence", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const profile: PerformanceProfile = {
    rating: 1500,
    interval: null,
    games: 1,
    decisions: 24,
    evidence: 18,
    phases: {
      opening: { rating: 1550, decisions: 12, evidence: 9 },
      middlegame: { rating: 0, decisions: 4, evidence: 3 },
      endgame: { rating: 1325, decisions: 8, evidence: 6 },
    },
  };
  const render = (elo: number, shown: PerformanceProfile) => {
    const markup = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <AccuracyCard side="white" cpl={18.5} accuracy={82} elo={elo} profile={shown} />
        </MantineProvider>
      </I18nextProvider>,
    );
    const container = document.createElement("div");
    container.innerHTML = markup;
    return container.textContent ?? "";
  };

  const text = render(1500, profile);
  expect(text).toContain("本局表现估计");
  expect(text).toContain("约 1500 Elo");
  expect(text).toContain("开局 1550 · 中局 — · 残局 1325");

  const belowFloor = render(1100, profile);
  expect(belowFloor).toContain("本局表现估计");
  expect(belowFloor).toContain("约 1100 Elo");
  expect(belowFloor).toContain("低于校准范围");

  const hidden = render(0, {
    ...profile,
    phases: {
      opening: { rating: 0, decisions: 4, evidence: 3 },
      middlegame: { rating: 0, decisions: 4, evidence: 3 },
      endgame: { rating: 0, decisions: 8, evidence: 6 },
    },
  });
  expect(hidden).toContain("82.0%");
  expect(hidden).toContain("本局表现估计 —");
  expect(hidden).toContain("开局 — · 中局 — · 残局 —");
});

test("the chart marks the same first endgame ply as the phase table in CP and WDL", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const store = createTreeStore(undefined, defaultTree("r3k2r/8/1q6/8/8/2B5/1N6/R3K2R b - - 0 20"));
  store.getState().setScore({ value: { type: "cp", value: 0 }, wdl: [333, 334, 333] });
  for (const move of ["Rg8", "Rg1", "Qxb2", "Bxb2"]) {
    store.getState().makeMove({ payload: move });
    store.getState().setScore({ value: { type: "cp", value: 0 }, wdl: [333, 334, 333] });
  }
  store.getInitialState = store.getState;
  const stats = getGameStats(store.getState().root);
  expect(stats.phases.endgamePly).toBe(3);
  expect(stats.phaseAccuracy.endgame.black?.moves).toBe(1);
  const atoms = createStore();
  for (const chartType of ["CP", "WDL"] as const) {
    atoms.set(reportTypeAtom, chartType);
    const markup = renderToStaticMarkup(
      <Provider store={atoms}>
        <I18nextProvider i18n={i18n}>
          <MantineProvider>
            <TreeStateContext.Provider value={store}>
              <EvalChart phases={stats.phases} isAnalysing={false} />
            </TreeStateContext.Provider>
          </MantineProvider>
        </I18nextProvider>
      </Provider>,
    );
    expect(markup).toContain('data-reference="2... Qxb2"');
  }
});

function DepthVerdict() {
  const verdict = useMoveQuality();
  return <output>{verdict && `${verdict.source} ${verdict.quality}`}</output>;
}

test("the badge upgrades a report only when every required live score is deep enough", () => {
  const store = createTreeStore();
  store.getState().makeMove({ payload: "e4" });
  const line = (uci: string, depth: number, value: number, multipv = 1): BestMoves => ({
    uciMoves: [uci],
    sanMoves: [],
    depth,
    multipv,
    nodes: 1,
    nps: 1,
    score: { value: { type: "cp", value }, wdl: null },
  });
  store.getState().addAnalysis([
    { best: [line("e2e4", 16, 0), line("d2d4", 16, -300, 2)], novelty: false, is_sacrifice: false },
    { best: [line("e7e5", 16, 0)], novelty: false, is_sacrifice: false },
  ]);
  store.getInitialState = store.getState;
  const atoms = createStore();
  const engineLines = engineMovesFamily({
    engine: "review-engine",
    tab: atoms.get(activeTabAtom)!,
  });
  const rootFen = store.getState().root.fen;
  const renderVerdict = (before: BestMoves[], after: BestMoves[] = []) => {
    atoms.set(
      engineLines,
      new Map([
        [`${rootFen}:`, before],
        [`${rootFen}:e2e4`, after],
      ]),
    );
    return renderToStaticMarkup(
      <Provider store={atoms}>
        <TreeStateContext.Provider value={store}>
          <DepthVerdict />
        </TreeStateContext.Provider>
      </Provider>,
    );
  };
  expect(renderVerdict([line("e2e4", 19, 20)])).toContain("report great");
  expect(renderVerdict([line("e2e4", 20, 20)])).toContain("engine best");
  expect(renderVerdict([line("d2d4", 28, 100)], [line("e7e5", 19, -45)])).toContain("report great");
  expect(renderVerdict([line("d2d4", 28, 100)], [line("e7e5", 20, -45)])).toContain(
    "engine mistake",
  );
});

test("Annotate can apply and remove Miss from the main symbol row and export it as PGN", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const store = createTreeStore();
  store.getState().makeMove({ payload: "e4" });
  store.getState().setAnnotation("??");
  store.getState().setAnnotation("±");
  store.getState().save();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test">
            <TreeStateContext.Provider value={store}>
              <AnnotationPanel />
            </TreeStateContext.Provider>
          </MantineProvider>
        </I18nextProvider>,
      ),
    );
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="漏着"]')!;
    expect(button.closest("[hidden]")).toBeNull();
    expect(button.textContent).toBe("⊗");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await act(async () => button.click());
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(store.getState().currentNode().annotations).toEqual(["⊗", "±"]);
    expect(store.getState().dirty).toBe(true);
    const exportPgn = () =>
      getPGN(store.getState().root, {
        headers: null,
        glyphs: true,
        variations: true,
        comments: false,
        extraMarkups: false,
      });
    expect(exportPgn()).toContain("1. e4 $9");
    await act(async () => button.click());
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(store.getState().currentNode().annotations).toEqual(["±"]);
    expect(exportPgn()).not.toContain("$9");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("the Chinese report shows separate counts for Great, Best, Excellent and Good", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const store = createTreeStore();
  const actions = store.getState();
  actions.makeMove({ payload: "e4" });
  actions.setEngineJudgment({ quality: "best" });
  actions.makeMove({ payload: "e5" });
  actions.setEngineJudgment({ quality: "excellent" });
  actions.makeMove({ payload: "Nf3" });
  actions.setEngineJudgment({ quality: "good" });
  actions.makeMove({ payload: "Nc6" });
  actions.setAnnotation("!");
  store.getInitialState = store.getState;
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MantineProvider>
        <TreeStateContext.Provider value={store}>
          <ReportPanel />
        </TreeStateContext.Provider>
      </MantineProvider>
    </I18nextProvider>,
  );
  for (const [label, white, black] of [
    ["绝佳着法", "0", "1"],
    ["最佳着法", "1", "0"],
    ["极好", "0", "1"],
    ["好着", "1", "0"],
  ]) {
    const rows = Array.from(container.querySelectorAll('table[aria-label="走法评价"] tbody tr'));
    const row = rows.find((tr) => tr.querySelector("th")?.textContent?.includes(label));
    expect(Array.from(row!.querySelectorAll("td"), (cell) => cell.textContent)).toEqual([
      white,
      black,
    ]);
  }
});

test.each([false, true])(
  "game notation retains review glyphs and book moves in table mode %s",
  async (table) => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
    const store = createTreeStore();
    const actions = store.getState();
    actions.makeMove({ payload: "e4" });
    actions.setEngineJudgment({ quality: "book", book: true });
    actions.makeMove({ payload: "e5" });
    actions.setEngineJudgment({ quality: "great", annotation: "!" });
    store.getInitialState = store.getState;
    const atoms = createStore();
    atoms.set(tableViewAtom, table);
    atoms.set(currentShowCommentsAtom, true);
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Provider store={atoms}>
          <MantineProvider>
            <TreeStateContext.Provider value={store}>
              <GameNotation />
            </TreeStateContext.Provider>
          </MantineProvider>
        </Provider>
      </I18nextProvider>,
    );
    expect(container.querySelector("button .tabler-icon-book")).toBeTruthy();
    expect(container.querySelector('button[aria-current="step"]')?.textContent).toContain("e5!");
    expect(Boolean(container.querySelector("table"))).toBe(table);
    expect(store.getState().root.children[0].children[0].annotations).toEqual([]);
  },
);

test.each([
  { table: false, scheme: "light" },
  { table: false, scheme: "dark" },
  { table: true, scheme: "light" },
  { table: true, scheme: "dark" },
] as const)(
  "game notation restores the current-move highlight after revisiting an analyzed move ($scheme, table $table)",
  async ({ table, scheme }) => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
    const store = createTreeStore(
      undefined,
      defaultTree("r4rk1/1pp3B1/pb2p3/N3p2Q/P3P3/3q4/6PP/3R3K b - - 0 23"),
    );
    const actions = store.getState();
    actions.makeMoves({ payload: ["Qf1+", "Rxf1", "Rxf1#"] });
    actions.setEngineJudgment({ quality: "best" });
    actions.goToStart();
    actions.makeMoves({ payload: ["Rf1+", "Rxf1", "Qxf1#"] });
    actions.setAnnotation("!");
    actions.goToEnd();
    const atoms = createStore();
    atoms.set(moveNotationTypeAtom, "letters");
    atoms.set(tableViewAtom, table);
    atoms.set(currentShowCommentsAtom, true);
    atoms.set(currentShowVariationsAtom, true);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <Provider store={atoms}>
              <MantineProvider forceColorScheme={scheme}>
                <TreeStateContext.Provider value={store}>
                  <GameNotation />
                </TreeStateContext.Provider>
              </MantineProvider>
            </Provider>
          </I18nextProvider>,
        );
      });

      const checkSelection = (san: string) => {
        const selected = container.querySelectorAll<HTMLButtonElement>(
          'button[aria-current="step"]',
        );
        expect(selected).toHaveLength(1);
        const button = selected[0];
        expect(button.textContent).toBe(san);
        const style = getComputedStyle(button);
        // jsdom leaves CSS variables unresolved in computed colors.
        const bg = style.backgroundColor.replace(/^var\((--[^)]+)\)$/, (_, name) =>
          style.getPropertyValue(name),
        );
        expect(bg).toMatch(/^rgba?\(/);
        expect(bg).not.toBe("rgba(0, 0, 0, 0)");
        return bg;
      };
      const clickMove = async (san: string) => {
        const button = Array.from(container.querySelectorAll("button"))
          .reverse()
          .find((candidate) => candidate.textContent === san);
        expect(button).toBeDefined();
        await act(async () => button!.click());
        return checkSelection(san);
      };

      const initial = checkSelection("Rxf1#");
      const mate = container.querySelector<HTMLButtonElement>('button[aria-current="step"]')!;
      await clickMove("Rxf1");
      expect(store.getState().position).toEqual([0, 0]);
      expect(getComputedStyle(mate).backgroundColor).not.toBe("var(--move-selected-bg)");
      expect(await clickMove("Rxf1#")).toBe(initial);
      await act(async () => actions.goToPrevious());
      checkSelection("Rxf1");
      expect(await clickMove("Rxf1#")).toBe(initial);
      await clickMove("Qxf1#!");
      expect(await clickMove("Rxf1#")).toBe(initial);
      await act(async () => actions.goToStart());
      expect(container.querySelector('[aria-current="step"]')).toBeNull();
      await act(async () => actions.goToEnd());
      expect(checkSelection("Rxf1#")).toBe(initial);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

test("ordinary positive ratings have distinct board icons without notation glyphs", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const store = createTreeStore();
  const actions = store.getState();
  actions.makeMove({ payload: "h4" });
  store.getInitialState = store.getState;
  const atoms = createStore();
  const container = document.createElement("div");
  const renderBoard = () => {
    container.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Provider store={atoms}>
          <MantineProvider>
            <TreeStateContext.Provider value={store}>
              <Board editingMode={false} boardRef={{ current: null }} />
            </TreeStateContext.Provider>
          </MantineProvider>
        </Provider>
      </I18nextProvider>,
    );
  };
  const icons = new Set<string>();
  for (const [quality, label] of [
    ["best", "最佳着法"],
    ["excellent", "极好"],
    ["good", "好着"],
  ] as const) {
    actions.setEngineJudgment({ quality });
    renderBoard();
    const marker = container.querySelector<HTMLDivElement>(`[role="img"][aria-label="${label}"]`);
    const icon = marker?.querySelector("svg");
    expect(icon).toBeTruthy();
    icons.add(icon!.innerHTML);
    expect(getDisplayedAnnotations(store.getState().currentNode())).toEqual([]);
  }
  expect(icons.size).toBe(3);

  const assertRightEdgeAnnotation = () => {
    renderBoard();
    const marker = container.querySelector<HTMLDivElement>('[role="img"][aria-label="!"]')!;
    expect(marker.querySelector("svg")).toBeTruthy();
    expect(container.querySelector('[role="img"][aria-label="好着"]')).toBeNull();
    expect(marker.parentElement?.style.left).toBe("87.5%");
    expect(marker.style.left).toBe("67.5%");
    expect(marker.parentElement?.style.pointerEvents).toBe("none");
  };
  actions.setAnnotation("!");
  assertRightEdgeAnnotation();

  actions.makeMove({ payload: "a5" });
  actions.setHeaders({ ...store.getState().headers, orientation: "black" });
  actions.setAnnotation("!");
  assertRightEdgeAnnotation();
});
