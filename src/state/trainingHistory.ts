import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

type TrainingHistoryEntry = {
    scope: string;
    analyzedAt: number;
    engineId: string;
    engineName: string;
    engineVersion: string;
    sampling?: "primary";
    games: number;
    screened: number;
    best: number;
    nearBest: number;
};

const HISTORY_LIMIT = 100;

export const trainingHistoryAtom = atomWithStorage<TrainingHistoryEntry[]>(
    "training-history-v1",
    [],
    undefined,
    { getOnInit: true },
);

export const recordTrainingHistoryAtom = atom(null, (get, set, entry: TrainingHistoryEntry) => {
    const day = new Date(entry.analyzedAt).toDateString();
    const history = get(trainingHistoryAtom).filter(
        (previous) =>
            previous.scope !== entry.scope ||
            previous.engineId !== entry.engineId ||
            previous.engineVersion !== entry.engineVersion ||
            new Date(previous.analyzedAt).toDateString() !== day,
    );
    set(trainingHistoryAtom, [entry, ...history].slice(0, HISTORY_LIMIT));
});
