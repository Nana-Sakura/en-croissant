import { MantineProvider } from "@mantine/core";
import { INITIAL_FEN } from "chessops/fen";
import i18next from "i18next";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SWRConfig } from "swr";
import { expect, test, vi } from "vitest";
import type {
  commands,
  events,
  NormalizedGame,
  Result,
  Token,
  TrainingAnalysis,
  TrainingOpening,
} from "@/bindings";
import TrainingDiagnosis from "@/components/home/PersonalCardPanels/TrainingDiagnosis";
import TrainingHistory from "@/components/home/PersonalCardPanels/TrainingHistory";
import TrainingPanel from "@/components/home/PersonalCardPanels/TrainingPanel";
import { activeTabAtom, tabsAtom } from "@/state/atoms";
import zh from "@/translation/zh-CN.json";
import type { query_games } from "@/utils/db";
import { trainingPractice } from "@/utils/trainingPractice";
import { reviewTrainingGame, sampleTrainingGame } from "@/utils/trainingReview";

const {
  navigate,
  lexPgn,
  queryGames,
  analyzeTrainingPositions,
  cancelAnalysis,
  clearProgress,
  openUrl,
  inspectTrainingOpenings,
} = vi.hoisted(() => ({
  navigate: vi.fn<() => void>(),
  lexPgn: vi.fn<typeof commands.lexPgn>(),
  queryGames: vi.fn<typeof query_games>(),
  analyzeTrainingPositions: vi.fn<typeof commands.analyzeTrainingPositions>(),
  cancelAnalysis: vi
    .fn<typeof commands.cancelAnalysis>()
    .mockResolvedValue({ status: "ok", data: null }),
  clearProgress: vi.fn<typeof commands.clearProgress>().mockResolvedValue(undefined),
  openUrl: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
  inspectTrainingOpenings: vi.fn<(games: string[][]) => Promise<(TrainingOpening | null)[]>>(
    async (games) => games.map(() => null),
  ),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("@/bindings", () => ({
  commands: {
    lexPgn,
    analyzeTrainingPositions,
    inspectTrainingOpenings,
    cancelAnalysis,
    clearProgress,
    getProgress: vi.fn<typeof commands.getProgress>().mockResolvedValue(null),
  },
  events: {
    progressEvent: {
      listen: vi.fn<typeof events.progressEvent.listen>().mockResolvedValue(() => undefined),
    },
  },
}));
vi.mock("@/state/atoms", async (importOriginal) => {
  const { atom } = await import("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/atoms")>()),
    enginesAtom: atom([
      { id: "sf", type: "local", name: "Stockfish", version: "test", path: "/test/stockfish" },
    ]),
  };
});
vi.mock("@/utils/db", () => ({ query_games: queryGames }));

async function setupTrainingUi() {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const store = createStore();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  if (!scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: () => undefined,
    });
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  return {
    store,
    container,
    render: (content: ReactNode) =>
      act(async () => {
        root.render(
          <Provider store={store}>
            <I18nextProvider i18n={i18n}>
              <MantineProvider env="test">
                <SWRConfig value={{ provider: () => new Map() }}>{content}</SWRConfig>
              </MantineProvider>
            </I18nextProvider>
          </Provider>,
        );
      }),
    buttons: (label: string) =>
      [...container.querySelectorAll("button")].filter((element) =>
        element.textContent?.includes(label),
      ),
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
      localStorage.removeItem("training-reports-v1");
      localStorage.removeItem("training-history-v1");
      if (!scrollIntoView) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      vi.unstubAllGlobals();
    },
  };
}

test("partial Rapid results can reopen the original black move or start one ply earlier", async () => {
  const game: NormalizedGame = {
    id: 37,
    fen: INITIAL_FEN,
    site: "Chess.com",
    event: "Live Chess",
    white: "Bob",
    black: "Alice",
    result: "1-0",
    time_control: "600",
    moves: "1. e4 e5 2. Nf3 Nc6 {[%emt 0:01:14.5]} 1-0",
  };
  const tokens: Token[] = [
    ...["e4", "e5", "Nf3", "Nc6"].map((san): Token => ({ type: "San", value: san })),
    { type: "Comment", value: "[%emt 0:01:14.5]" },
    { type: "Outcome", value: "1-0" },
  ];
  queryGames.mockResolvedValue({ data: [game], count: null });
  inspectTrainingOpenings.mockResolvedValueOnce([
    { bookPlies: 3, departurePly: 4, opening: "King's Knight Opening" },
  ]);
  lexPgn.mockResolvedValue({ status: "ok", data: tokens });
  const { store, container, render, buttons, cleanup } = await setupTrainingUi();
  try {
    await render(<TrainingPanel sources={[{ file: "personal.db", player: "Alice" }]} />);
    expect(container.querySelector("input")?.value).toBe("快棋");
    expect(container.textContent).toContain("2... Nc6");
    expect(container.textContent).toContain("本方先脱谱 1 盘");
    let finish!: (result: Result<TrainingAnalysis, string>) => void;
    analyzeTrainingPositions.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => buttons("分析关键局面")[0]?.click());
    const id = analyzeTrainingPositions.mock.calls.at(-1)?.[0];
    expect(analyzeTrainingPositions).toHaveBeenCalledWith(
      id,
      "/test/stockfish",
      [
        {
          moves: ["e2e4", "e7e5", "g1f3", "b8c6"],
          candidates: [
            { ply: 4, kind: "longThink" },
            { ply: 2, kind: "ordinary" },
          ],
        },
      ],
      true,
    );
    await act(async () => buttons("取消")[0]?.click());
    expect(cancelAnalysis).toHaveBeenCalledWith(id);
    await act(async () =>
      finish({
        status: "ok",
        data: {
          status: "cancelled",
          screened: 2,
          screenedGames: 1,
          screenedBest: 1,
          screenedNearBest: 1,
          screenedMoves: [
            { gameIndex: 0, ply: 4, quality: "other" },
            { gameIndex: 0, ply: 2, quality: "best" },
          ],
          shortlisted: 2,
          reviewed: 1,
          findings: [
            {
              gameIndex: 0,
              ply: 4,
              kind: "loss",
              loss: 24,
              depth: 12,
              bestLine: ["Nf6"],
              playedLine: ["Nc6", "Bb5"],
            },
          ],
        },
      }),
    );
    expect(container.textContent).toContain("已复核 1 / 2 个入选局面");
    expect(container.querySelector('[aria-label="训练记录"]')).toBeNull();
    expect(container.textContent).toContain("命中引擎首选 · 1 / 2（50%）");
    expect(container.textContent).toContain("接近首选 · 1 / 2（50%）");
    const rows = [...container.querySelectorAll('[aria-label="着法用时"] tbody tr')];
    expect(rows[0].textContent).toBe("长考0 / 1（0%）0 / 1（0%）");
    expect(rows[1].textContent).toBe("余时充足时的快走——");
    expect(rows[3].textContent).toBe("缺少用时记录1 / 1（100%）1 / 1（100%）");
    expect(container.textContent).toContain("实战着法后的引擎应对 · Bb5");
    expect(container.textContent).toContain("找出长考时漏掉了什么");
    expect(container.textContent).toContain("复盘脱谱时的明显失分");
    expect(container.querySelector('[aria-label="对局阶段"] tbody')?.textContent).toContain(
      "残局——",
    );
    expect(buttons("在 Lichess 练一步杀")).toHaveLength(0);
    expect(clearProgress).toHaveBeenCalledWith(id);
    const [button] = buttons("在分析中打开");
    expect(button).toBeDefined();
    await act(async () => button?.click());
    const tab = store.get(tabsAtom).find(({ value }) => value === store.get(activeTabAtom));
    expect(tab).toMatchObject({
      type: "analysis",
      gameOrigin: { kind: "database", database: "personal.db", gameId: 37 },
    });
    expect(JSON.parse(sessionStorage.getItem(tab!.value)!).state).toMatchObject({
      position: [0, 0, 0, 0],
      headers: { orientation: "black" },
    });
    expect(navigate).toHaveBeenCalledWith({ to: "/" });
    const [retry] = buttons("从 2... 落子前重算");
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    const retryTab = store.get(tabsAtom).find(({ value }) => value === store.get(activeTabAtom));
    expect(retryTab?.gameOrigin).toEqual(tab?.gameOrigin);
    expect(JSON.parse(sessionStorage.getItem(retryTab!.value)!).state).toMatchObject({
      position: [0, 0, 0],
      headers: { orientation: "black" },
    });
  } finally {
    cleanup();
    sessionStorage.clear();
  }
});

test("clock pressure is visible without engine analysis and does not trigger quick-play coaching", async () => {
  const game: NormalizedGame = {
    id: 72,
    fen: INITIAL_FEN,
    site: "Chess.com",
    event: "Live Chess",
    white: "Alice",
    black: "Bob",
    result: "1-0",
    time_control: "600",
    moves:
      "1. e4 {[%clk 0:09:57]} e5 2. Nf3 {[%clk 0:00:23]} Nc6 3. Bb5 {[%clk 0:00:21]} a6 4. Ba4 {[%clk 0:00:19]} Nf6 5. O-O {[%clk 0:00:18]} Be7 1-0",
  };
  queryGames.mockResolvedValueOnce({ data: [game], count: null });
  analyzeTrainingPositions.mockResolvedValueOnce({
    status: "ok",
    data: {
      status: "complete",
      screened: 1,
      screenedGames: 1,
      screenedBest: 0,
      screenedNearBest: 0,
      reusedSearches: 0,
      screenedMoves: [{ gameIndex: 0, ply: 9, quality: "other" }],
      shortlisted: 1,
      reviewed: 1,
      findings: [
        {
          gameIndex: 0,
          ply: 9,
          kind: "loss",
          loss: 25,
          depth: 12,
          bestLine: ["d3"],
          playedLine: ["O-O"],
        },
      ],
    },
  });
  const { store, container, render, buttons, cleanup } = await setupTrainingUi();
  try {
    await render(<TrainingPanel sources={[{ file: "personal.db", player: "Alice" }]} />);
    expect(container.textContent).toContain("读秒下的决策 · 3 / 5 手");
    expect(container.textContent).toContain("第 3 回合");
    expect(buttons("回看读秒前五手")).toHaveLength(1);
    await act(async () => buttons("分析关键局面")[0]?.click());
    expect(container.textContent).toContain("读秒中 · ≈ 1秒 · 落子前剩 19秒 · 读秒线 ≤ 30秒");
    expect(container.textContent).not.toContain("快走前检查对手的威胁");
    expect(container.querySelector('[aria-label="着法用时"] tbody')?.textContent).toContain(
      "读秒中0 / 1",
    );
    lexPgn.mockResolvedValueOnce({
      status: "ok",
      data: [
        ...["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7"].map(
          (san): Token => ({ type: "San", value: san }),
        ),
        { type: "Outcome", value: "1-0" },
      ],
    });
    await act(async () => buttons("回看读秒前五手")[0]?.click());
    const tab = store.get(tabsAtom).find(({ value }) => value === store.get(activeTabAtom));
    expect(tab?.gameOrigin).toMatchObject({ gameId: 72 });
    expect(JSON.parse(sessionStorage.getItem(tab!.value)!).state.position).toEqual([0, 0]);
  } finally {
    cleanup();
    sessionStorage.clear();
  }
});

test("review cards can be sorted and filtered by actual move time, including ordinary samples", async () => {
  const game: NormalizedGame = {
    id: 38,
    fen: INITIAL_FEN,
    site: "Chess.com",
    event: "Live Chess",
    date: "2026-11-25",
    white: "Bob",
    black: "Alice",
    result: "1-0",
    time_control: "120+1",
    moves:
      "1. e4 e5 {[%clk 0:01:55]} 2. Nf3 Nc6 {[%clk 0:01:51]} " +
      "3. Bb5 a6 {[%clk 0:01:49]} 4. Ba4 Nf6 {[%clk 0:01:47]} " +
      "5. O-O Be7 {[%clk 0:01:45]} 6. Re1 b5 {[%clk 0:01:45]} 1-0",
  };
  const review = reviewTrainingGame(game, { file: "personal.db", player: "Alice" }, "bullet");
  const sample = review && sampleTrainingGame(review);
  const newer = reviewTrainingGame(
    { ...game, id: 39, date: "2026-11-26", moves: "1. e4 e5 1-0" },
    { file: "personal.db", player: "Alice" },
    "bullet",
  );
  const newerSample = newer && sampleTrainingGame(newer);
  expect(newerSample?.input.candidates).toEqual([{ ply: 2, kind: "ordinary" }]);
  expect(sample?.input.candidates).toEqual([
    { ply: 12, kind: "quick" },
    { ply: 10, kind: "quick" },
  ]);
  analyzeTrainingPositions.mockResolvedValueOnce({
    status: "ok",
    data: {
      status: "complete",
      screened: 3,
      screenedGames: 2,
      screenedBest: 0,
      screenedNearBest: 0,
      reusedSearches: 2,
      screenedMoves: [
        { gameIndex: 1, ply: 10, quality: "other" },
        { gameIndex: 1, ply: 12, quality: "other" },
        { gameIndex: 0, ply: 2, quality: "other" },
      ],
      shortlisted: 3,
      reviewed: 3,
      findings: [
        {
          gameIndex: 1,
          ply: 10,
          kind: "loss",
          loss: 24,
          depth: 12,
          bestLine: ["Nxe4"],
          playedLine: ["Be7"],
        },
        {
          gameIndex: 0,
          ply: 2,
          kind: "loss",
          loss: 30,
          depth: 12,
          bestLine: ["c5"],
          playedLine: ["e5"],
        },
        {
          gameIndex: 1,
          ply: 12,
          kind: "loss",
          loss: 40,
          depth: 12,
          bestLine: ["O-O"],
          playedLine: ["b5"],
        },
      ],
    },
  });

  const { container, render, buttons, cleanup } = await setupTrainingUi();
  const openMove = vi
    .fn<React.ComponentProps<typeof TrainingDiagnosis>["openMove"]>()
    .mockResolvedValue(undefined);
  function cardOrder() {
    return buttons("在分析中打开").map(
      (button) => button.parentElement?.textContent?.match(/\d+\.\.\. \w+/)?.[0],
    );
  }
  async function selectOption(control: string, label: string) {
    const input = [...container.querySelectorAll<HTMLInputElement>('[role="combobox"]')].find(
      (input) => input.labels?.[0]?.textContent === control,
    );
    expect(input).toBeDefined();
    await act(async () => input?.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === label,
    );
    expect(option).toBeDefined();
    await act(async () => option?.click());
  }
  try {
    await render(
      <TrainingDiagnosis
        samples={sample && newerSample ? [newerSample, sample] : []}
        scope="bullet"
        openingMove={null}
        openMove={openMove}
      />,
    );
    await act(async () => buttons("分析关键局面")[0]?.click());
    expect(cardOrder()).toEqual(["6... b5", "1... e5", "5... Be7"]);
    expect(container.textContent).toContain("复用了 2 次引擎比较");
    expect(container.textContent).toContain(
      "余时充足时的快走 · ≈ 3秒 · 落子前剩 107秒 · 快走 ≤ 10秒",
    );
    expect(container.querySelector('[aria-label="着法用时"] tbody')?.textContent).toContain(
      "余时充足时的快走0 / 2（0%）0 / 2（0%）",
    );
    expect(container.textContent).toContain("快走前检查对手的威胁");
    expect(container.textContent).toContain("2 个已复核局面 · 来自 1 盘");
    await selectOption("按用时筛选复核局面", "余时充足时的快走");
    expect(cardOrder()).toEqual(["6... b5", "5... Be7"]);
    await selectOption("复核局面排序", "用时从长到短");
    expect(cardOrder()).toEqual(["5... Be7", "6... b5"]);
    await act(async () => buttons("从 6... 落子前重算")[0]?.click());
    expect(openMove).toHaveBeenCalledWith(
      expect.objectContaining({ game, move: expect.objectContaining({ ply: 12 }) }),
      { beforeMove: true },
    );
    await act(async () => buttons("在分析中打开")[0]?.click());
    expect(openMove).toHaveBeenCalledWith(
      expect.objectContaining({ game, move: expect.objectContaining({ ply: 10 }) }),
    );
    await selectOption("按用时筛选复核局面", "全部局面");
    await selectOption("复核局面排序", "最近对局优先");
    expect(cardOrder()).toEqual(["1... e5", "5... Be7", "6... b5"]);
  } finally {
    cleanup();
  }
});

test("a verified immediate mate reply offers the matching Lichess practice", async () => {
  const game: NormalizedGame = {
    id: 40,
    fen: INITIAL_FEN,
    site: "Chess.com",
    event: "Live Chess",
    white: "Alice",
    black: "Bob",
    result: "0-1",
    time_control: "600",
    moves: "1. f3 e5 2. g4 {[%emt 0:00:30]} Qh4# 0-1",
  };
  const review = reviewTrainingGame(game, { file: "personal.db", player: "Alice" }, "rapid");
  const sample = review && sampleTrainingGame(review);
  expect(sample?.input.candidates).toContainEqual({ ply: 3, kind: "longThink" });
  analyzeTrainingPositions.mockResolvedValueOnce({
    status: "ok",
    data: {
      status: "complete",
      screened: 1,
      screenedGames: 1,
      screenedBest: 0,
      screenedNearBest: 0,
      screenedMoves: [{ gameIndex: 0, ply: 3, quality: "other" }],
      shortlisted: 1,
      reviewed: 1,
      findings: [
        {
          gameIndex: 0,
          ply: 3,
          kind: "loss",
          loss: 40,
          depth: 12,
          bestLine: ["e4"],
          playedLine: ["g4", "Qh4#"],
        },
      ],
    } satisfies TrainingAnalysis,
  });
  const { container, render, buttons, cleanup } = await setupTrainingUi();
  try {
    await render(
      <TrainingDiagnosis
        samples={sample ? [sample] : []}
        scope="mate"
        openingMove={null}
        openMove={async () => {}}
      />,
    );
    await act(async () => buttons("分析关键局面")[0]?.click());
    expect(container.textContent).toContain("实战着法让对手可以一步将杀。");
    expect(container.textContent).toContain("检查双方的一步杀");
    const [practice] = buttons("在 Lichess 练一步杀");
    expect(practice).toBeDefined();
    await act(async () => practice?.click());
    expect(openUrl).toHaveBeenCalledWith("https://lichess.org/training/mateIn1");
  } finally {
    cleanup();
  }
});

test("recognizes an immediate hanging piece only if the review matches the played move", () => {
  const moves = ["g1f3", "e7e5", "f3h4", "d8h4"];
  const finding = {
    gameIndex: 0,
    ply: 3,
    kind: "loss",
    loss: 30,
    depth: 15,
    bestLine: ["Nxe5"],
    playedLine: ["Nh4", "Qxh4"],
  } as const;
  const report = {
    ...finding,
    bestLine: [...finding.bestLine],
    playedLine: [...finding.playedLine],
  };
  expect(trainingPractice(moves, report, false)).toBe("hangingPiece");
  expect(
    trainingPractice(moves, { ...report, playedLine: ["Ng5", "Qxh4"] }, false),
  ).toBeUndefined();
});

test("reuses the persisted analysis and keeps one history entry per day and scope", async () => {
  const game: NormalizedGame = {
    id: 41,
    fen: INITIAL_FEN,
    site: "Chess.com",
    event: "Live Chess",
    white: "Alice",
    black: "Bob",
    result: "1-0",
    time_control: "600",
    moves: "1. e4 e5 2. Nf3 Nc6 1-0",
  };
  const sample = sampleTrainingGame(
    reviewTrainingGame(game, { file: "personal.db", player: "Alice" }, "rapid")!,
  )!;
  const ply = sample.input.candidates[0].ply;
  const completed = {
    status: "ok",
    data: {
      status: "complete",
      screened: 1,
      screenedGames: 1,
      screenedBest: 1,
      screenedNearBest: 1,
      screenedMoves: [{ gameIndex: 0, ply, quality: "best" }],
      shortlisted: 0,
      reviewed: 0,
      findings: [],
    } satisfies TrainingAnalysis,
  } as const;
  analyzeTrainingPositions.mockResolvedValueOnce(completed).mockResolvedValueOnce(completed);
  const view = (
    <>
      <TrainingDiagnosis
        samples={[sample]}
        scope="persist"
        openingMove={null}
        openMove={async () => {}}
      />
      <TrainingHistory scope="persist" />
      <TrainingHistory scope="other" />
    </>
  );
  const first = await setupTrainingUi();
  try {
    await first.render(view);
    await act(async () => first.buttons("分析关键局面")[0]?.click());
    expect(first.container.textContent).toContain("命中引擎首选 · 1 / 1（100%）");
    const serialized = localStorage.getItem("training-reports-v1");
    expect(serialized).not.toBeNull();
    const [rerun] = first.buttons("重新分析");
    expect(rerun).toBeDefined();
    await act(async () => rerun?.click());
    expect(analyzeTrainingPositions.mock.lastCall?.[3]).toBe(false);
    expect(first.container.querySelectorAll('[aria-label="训练记录"] tbody tr')).toHaveLength(1);
    await first.render(null);
    const second = await setupTrainingUi();
    try {
      const calls = analyzeTrainingPositions.mock.calls.length;
      await second.render(view);
      const rows = second.container.querySelectorAll('[aria-label="训练记录"] tbody tr');
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent).toContain("Stockfish · test11 / 1（100%）1 / 1（100%）");
      expect(second.container.textContent).toContain("上次保存于本机");
      expect(second.container.textContent).toContain("命中引擎首选 · 1 / 1（100%）");
      expect(analyzeTrainingPositions).toHaveBeenCalledTimes(calls);
    } finally {
      second.cleanup();
    }
  } finally {
    first.cleanup();
  }
});

test("risk-selected moves stay in coverage and review cards but do not lower saved rates", async () => {
  const game: NormalizedGame = {
    id: 42,
    fen: INITIAL_FEN,
    site: "Chess.com",
    event: "Live Chess",
    white: "Alice",
    black: "Bob",
    result: "1-0",
    time_control: "600",
    moves:
      "1. Nf3 Nc6 2. Ng1 Nb8 3. Nf3 {[%emt 0:00:30]} Nc6 4. Ng1 Nb8 " +
      "5. f3 {[%clk 0:08:30]} e5 6. a3 {[%clk 0:08:29]} d6 7. b3 {[%clk 0:08:27]} a6 " +
      "8. c3 {[%clk 0:08:24]} b6 9. g4 {[%clk 0:08:15]} h6 10. e3 {[%clk 0:08:08]} 1-0",
  };
  const review = reviewTrainingGame(game, { file: "personal.db", player: "Alice" }, "rapid")!;
  const sample = sampleTrainingGame(review)!;
  const picks = sample.input.candidates;
  expect(picks).toHaveLength(4);
  const supplement = picks[3].ply;
  const san = sample.review.mainline[supplement - 1];
  analyzeTrainingPositions.mockResolvedValueOnce({
    status: "ok",
    data: {
      status: "complete",
      screened: 4,
      screenedGames: 1,
      screenedBest: 3,
      screenedNearBest: 3,
      screenedMoves: picks.map(({ ply }) => ({
        gameIndex: 0,
        ply,
        quality: ply === supplement ? "other" : "best",
      })),
      shortlisted: 1,
      reviewed: 1,
      findings: [
        {
          gameIndex: 0,
          ply: supplement,
          kind: "loss",
          loss: 32,
          depth: 16,
          bestLine: ["e3"],
          playedLine: [san],
        },
      ],
    },
  });
  const view = await setupTrainingUi();
  try {
    await view.render(
      <>
        <TrainingDiagnosis
          samples={[sample]}
          scope="risk"
          openingMove={null}
          openMove={async () => {}}
        />
        <TrainingHistory scope="risk" />
      </>,
    );
    await act(async () => view.buttons("分析关键局面")[0]?.click());
    expect(view.container.textContent).toContain("已筛查 4 / 4 个局面");
    expect(view.container.textContent).toContain("命中引擎首选 · 3 / 3（100%）");
    expect(view.container.textContent).toContain("接近首选 · 3 / 3（100%）");
    expect(view.container.querySelector('[aria-label="训练记录"] tbody')?.textContent).toContain(
      "3 / 3（100%）",
    );
    expect(view.buttons("在分析中打开")).toHaveLength(1);
    expect(view.container.textContent).toContain("· 补查");
  } finally {
    view.cleanup();
  }
});
