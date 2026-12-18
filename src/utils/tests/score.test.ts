import { expect, test } from "vitest";
import { formatScore, getAccuracy, getAnnotation, getCPLoss, getWinChance } from "../score";

test("should format a positive cp score correctly", () => {
    expect(formatScore({ type: "cp", value: 50 })).toBe("+0.50");
});

test("should format a negative cp score correctly", () => {
    expect(formatScore({ type: "cp", value: -50 })).toBe("-0.50");
});

test("should format a mate score correctly", () => {
    expect(formatScore({ type: "mate", value: 5 })).toBe("+M5");
    expect(formatScore({ type: "mate", value: -5 })).toBe("-M5");
});

test("should calculate the win chance correctly", () => {
    expect(getWinChance(0)).toBe(50);
    expect(getWinChance(100)).toBeCloseTo(59.1);
    expect(getWinChance(-500)).toBeCloseTo(13.69);
});

test("should calculate the accuracy correctly", () => {
    expect(getAccuracy({ type: "cp", value: 0 }, { type: "cp", value: 0 }, "white")).toBe(100);
    expect(getAccuracy({ type: "cp", value: 0 }, { type: "cp", value: -500 }, "white")).toBeCloseTo(
        19.07,
    );
});

test("should calculate the cp loss correctly", () => {
    expect(getCPLoss({ type: "cp", value: 0 }, { type: "cp", value: 50 }, "black")).toBe(50);
    expect(getCPLoss({ type: "mate", value: -1 }, { type: "cp", value: 0 }, "black")).toBe(1000);
});

test("should annotate as ??", () => {
    expect(getAnnotation(null, null, { type: "cp", value: -500 }, "white", [])).toBe("??");
    expect(getAnnotation(null, null, { type: "cp", value: 500 }, "black", [])).toBe("??");
});

test("should annotate as ?", () => {
    expect(getAnnotation(null, null, { type: "cp", value: -200 }, "white", [])).toBe("?");
    expect(getAnnotation(null, null, { type: "cp", value: 200 }, "black", [])).toBe("?");
});

test("should annotate as ?!", () => {
    expect(getAnnotation(null, null, { type: "cp", value: -100 }, "white", [])).toBe("?!");
    expect(getAnnotation(null, null, { type: "cp", value: 100 }, "black", [])).toBe("?!");
});

test("should not annotate", () => {
    expect(getAnnotation(null, null, { type: "cp", value: -50 }, "white", [])).toBe("");
    expect(getAnnotation(null, null, { type: "cp", value: 50 }, "black", [])).toBe("");
});

test("a centipawn display cap is not equivalent to a forced mate", () => {
    const mate = { type: "mate", value: 3 } as const;
    const won = { type: "cp", value: 1000 } as const;
    expect(getAccuracy(mate, won, "white")).toBeLessThan(100);
    expect(getAccuracy(mate, { type: "mate", value: 8 }, "white")).toBe(100);
    expect(getAccuracy({ type: "mate", value: -3 }, { type: "cp", value: -1000 }, "black")).toBe(
        getAccuracy(mate, won, "white"),
    );
});

test("invalid or strongly contradictory searches do not count as perfect play", () => {
    const equal = { type: "cp", value: 0 } as const;
    expect(getAccuracy(equal, { type: "dtz", value: 10 }, "white")).toBeNull();
    expect(getAccuracy(equal, { type: "mate", value: 0 }, "black")).toBeNull();
    expect(getAccuracy(equal, { type: "cp", value: -150 }, "black")).toBeNull();
    expect(getAccuracy(equal, { type: "cp", value: 1 }, "white")).toBe(100);
});
