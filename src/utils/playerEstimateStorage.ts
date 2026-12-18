import type { PerformanceProfile } from "./performance";

export const PLAYER_ESTIMATE_MODE_GAMES = {
    quick: 4,
    standard: 8,
    accurate: 16,
} as const;

export type PlayerEstimateMode = keyof typeof PLAYER_ESTIMATE_MODE_GAMES;
export const DEFAULT_PLAYER_ESTIMATE_MODE: PlayerEstimateMode = "standard";

const RESULTS_KEY = "player-estimate-results";
const MODE_KEY = "player-estimate-mode";
const MAX_RESULTS = 60;

type Sources = readonly { file: string; player: string }[];
type StoredResult = { profile: PerformanceProfile; savedAt: number };
type StoredResults = Record<string, StoredResult>;

function storage() {
    try {
        return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
        return null;
    }
}

export function playerEstimateResultKey(sources: Sources, maxGames: number) {
    const sourceKey = sources
        .map(({ file, player }) => `${file}\u0000${player}`)
        .sort()
        .join("\u0001");
    return `${maxGames}\u0002${sourceKey}`;
}

function readResults(): StoredResults {
    const store = storage();
    if (!store) return {};
    try {
        const parsed: unknown = JSON.parse(store.getItem(RESULTS_KEY) ?? "{}");
        return parsed && typeof parsed === "object" ? (parsed as StoredResults) : {};
    } catch {
        return {};
    }
}

function isProfile(value: unknown): value is PerformanceProfile {
    if (!value || typeof value !== "object") return false;
    const profile = value as Partial<PerformanceProfile>;
    return (
        typeof profile.rating === "number" &&
        typeof profile.games === "number" &&
        typeof profile.decisions === "number" &&
        typeof profile.evidence === "number" &&
        !!profile.phases &&
        typeof profile.phases === "object"
    );
}

export function loadPlayerEstimate(sources: Sources, maxGames: number): PerformanceProfile | null {
    const stored = readResults()[playerEstimateResultKey(sources, maxGames)];
    return isProfile(stored?.profile) ? stored.profile : null;
}

export function savePlayerEstimate(
    sources: Sources,
    maxGames: number,
    profile: PerformanceProfile,
) {
    const store = storage();
    if (!store) return;
    try {
        const results = readResults();
        results[playerEstimateResultKey(sources, maxGames)] = {
            profile,
            savedAt: Date.now(),
        };
        const kept = Object.entries(results)
            .sort((a, b) => b[1].savedAt - a[1].savedAt)
            .slice(0, MAX_RESULTS);
        store.setItem(RESULTS_KEY, JSON.stringify(Object.fromEntries(kept)));
    } catch {
        // Storage can be unavailable or full; the estimate still works this session.
    }
}

export function loadPlayerEstimateMode(): PlayerEstimateMode {
    try {
        const value = storage()?.getItem(MODE_KEY);
        if (value && value in PLAYER_ESTIMATE_MODE_GAMES) {
            return value as PlayerEstimateMode;
        }
    } catch {
        // Fall back to the default mode when storage is unavailable.
    }
    return DEFAULT_PLAYER_ESTIMATE_MODE;
}

export function savePlayerEstimateMode(mode: PlayerEstimateMode) {
    try {
        storage()?.setItem(MODE_KEY, mode);
    } catch {
        // Ignore storage failures; the selected mode still applies this session.
    }
}
