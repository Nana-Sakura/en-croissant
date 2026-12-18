import { MantineProvider } from "@mantine/core";
import { INITIAL_FEN } from "chessops/fen";
import i18next from "i18next";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { beforeEach, expect, test, vi } from "vitest";
import type { BestMoves, ScoreValue } from "@/bindings/generated";
import type { commands, MoveAnalysis, NormalizedGame } from "@/bindings";
import PlayerEstimateButton from "@/components/home/PlayerEstimateButton";
import { enginesAtom } from "@/state/atoms";
import zh from "@/translation/zh-CN.json";
import type { query_games } from "@/utils/db";
import { clearPlayerEstimateCache, gameMoves } from "@/utils/playerEstimate";

const { queryMock, analyzeMock, cancelMock } = vi.hoisted(() => ({
  queryMock: vi.fn<typeof query_games>(),
  analyzeMock: vi.fn<typeof commands.analyzeGame>(),
  cancelMock: vi.fn<typeof commands.cancelAnalysis>(),
}));

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("@/utils/db", () => ({ query_games: queryMock }));
vi.mock("@/bindings", () => ({
  commands: { analyzeGame: analyzeMock, cancelAnalysis: cancelMock },
  events: {
    progressEvent: { listen: vi.fn<() => Promise<() => void>>(async () => () => undefined) },
  },
}));
vi.mock("@/state/atoms", async (importOriginal) => {
  const { atom } = await import("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/atoms")>()),
    enginesAtom: atom([
      { id: "sf", type: "local", name: "Stockfish", version: "test", path: "/engine" },
    ]),
  };
});

beforeEach(() => {
  vi.resetAllMocks();
  cancelMock.mockResolvedValue({ status: "ok", data: null });
  localStorage.clear();
  clearPlayerEstimateCache();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const LONG_MOVES =
  "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7";

const cp = (value: number): ScoreValue => ({ type: "cp", value });

function bestLine(uci: string, value: number, multipv = 1): BestMoves {
  return {
    nodes: 1,
    depth: 18,
    score: { value: cp(value), wdl: null },
    uciMoves: [uci],
    sanMoves: [],
    multipv,
    nps: 1,
  };
}

function linearAnalysis(ucis: readonly string[]): MoveAnalysis[] {
  const position = (lines: BestMoves[]): MoveAnalysis => ({
    best: lines,
    novelty: false,
    is_sacrifice: false,
    book: false,
  });
  return [
    ...ucis.map((uci) => position([bestLine(uci, 0), bestLine("a2a3", -10, 2)])),
    position([bestLine("b1c3", 0)]),
  ];
}

function game(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    id: 1,
    fen: INITIAL_FEN,
    event: "",
    site: "",
    white: "Tester",
    black: "Opponent",
    result: "1-0",
    moves: LONG_MOVES,
    time_control: "180+2",
    ...overrides,
  };
}

function findEstimateButton(container: HTMLElement) {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("估算 Elo"),
  );
}

async function renderEstimate(container: HTMLElement, store = createStore()) {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": zh } });
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test">
            <PlayerEstimateButton sources={[{ file: "db", player: "Tester" }]} />
          </MantineProvider>
        </I18nextProvider>
      </Provider>,
    );
  });
  return root;
}

test("estimates Elo for a player from analyzed games", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const parsed = gameMoves(LONG_MOVES, INITIAL_FEN);
  if (!parsed) throw new Error("fixture failed to parse");
  queryMock.mockResolvedValue({ data: [game()], count: 1 });
  analyzeMock.mockResolvedValue({ status: "ok", data: linearAnalysis(parsed.ucis) });
  const container = document.createElement("div");
  document.body.append(container);
  const root = await renderEstimate(container);
  try {
    const button = findEstimateButton(container);
    expect(button?.textContent).toContain("估算 Elo");
    await act(async () => {
      button?.click();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("1 局 · 10 个决策");
    });
    expect(container.textContent).toContain("综合估算");
    expect(queryMock).toHaveBeenCalledWith("db", expect.objectContaining({ player1: "Tester" }));
    expect(analyzeMock).toHaveBeenCalledTimes(1);
    expect(analyzeMock.mock.calls[0][0]).toMatch(/^player-estimate-.+-0-1$/);
    expect(analyzeMock.mock.calls[0][3]).toMatchObject({
      fen: INITIAL_FEN,
      moves: parsed.ucis,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("asks for a local engine when none is configured", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const store = createStore();
  store.set(enginesAtom, []);
  const container = document.createElement("div");
  document.body.append(container);
  const root = await renderEstimate(container, store);
  try {
    const button = findEstimateButton(container);
    await act(async () => {
      button?.click();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("请先在设置中添加本地引擎。");
    });
    expect(analyzeMock).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("restores the last estimate after remounting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const parsed = gameMoves(LONG_MOVES, INITIAL_FEN);
  if (!parsed) throw new Error("fixture failed to parse");
  queryMock.mockResolvedValue({ data: [game()], count: 1 });
  analyzeMock.mockResolvedValue({ status: "ok", data: linearAnalysis(parsed.ucis) });
  const container = document.createElement("div");
  document.body.append(container);
  let root: ReturnType<typeof createRoot> | null = await renderEstimate(container);
  let restoredContainer: HTMLDivElement | null = null;
  let restoredRoot: ReturnType<typeof createRoot> | null = null;
  try {
    const button = findEstimateButton(container);
    await act(async () => {
      button?.click();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("1 局 · 10 个决策");
    });
    await act(async () => root?.unmount());
    root = null;
    container.remove();

    restoredContainer = document.createElement("div");
    document.body.append(restoredContainer);
    restoredRoot = await renderEstimate(restoredContainer);
    await vi.waitFor(() => {
      expect(restoredContainer?.textContent).toContain("1 局 · 10 个决策");
    });
    expect(restoredContainer.textContent).toContain("综合估算");
    expect(analyzeMock).toHaveBeenCalledTimes(1);
  } finally {
    if (root) await act(async () => root?.unmount());
    if (restoredRoot) await act(async () => restoredRoot?.unmount());
    container.remove();
    restoredContainer?.remove();
    vi.unstubAllGlobals();
  }
});

test("changing the mode updates the hint and remembers the choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const container = document.createElement("div");
  document.body.append(container);
  const root = await renderEstimate(container);
  try {
    expect(container.textContent).toContain("最多 8 局");
    const accurate = container.querySelector<HTMLInputElement>('input[value="accurate"]');
    expect(accurate).not.toBeNull();
    await act(async () => {
      accurate?.click();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("最多 16 局");
    });
    expect(localStorage.getItem("player-estimate-mode")).toBe("accurate");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("high-accuracy mode analyzes up to sixteen games", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const parsed = gameMoves(LONG_MOVES, INITIAL_FEN);
  if (!parsed) throw new Error("fixture failed to parse");
  queryMock.mockResolvedValue({
    data: Array.from({ length: 20 }, (_, index) => game({ id: index + 1 })),
    count: 20,
  });
  analyzeMock.mockResolvedValue({ status: "ok", data: linearAnalysis(parsed.ucis) });
  const container = document.createElement("div");
  document.body.append(container);
  const root = await renderEstimate(container);
  try {
    const accurate = container.querySelector<HTMLInputElement>('input[value="accurate"]');
    expect(accurate).not.toBeNull();
    await act(async () => {
      accurate?.click();
    });
    const button = findEstimateButton(container);
    await act(async () => {
      button?.click();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("16 局 · ");
    });
    expect(analyzeMock).toHaveBeenCalledTimes(16);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
