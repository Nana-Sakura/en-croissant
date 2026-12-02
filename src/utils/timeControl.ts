export function parseClockTimeControl(timeControl: string) {
    const match = /^(\d+)(?:\+(\d+))?$/.exec(timeControl.trim());
    if (!match) return undefined;

    const initial = Number(match[1]);
    const increment = Number(match[2] ?? 0);
    if (!Number.isSafeInteger(initial + increment * 40) || initial + increment === 0) {
        return undefined;
    }
    return { initial, increment };
}

export function getTimeControl(website: string | null, timeControl: string) {
    timeControl = timeControl.trim();
    if (/^1\/\d+$/.test(timeControl)) {
        return "daily";
    }
    if (timeControl === "-") {
        return "correspondence";
    }
    const clock = parseClockTimeControl(timeControl);
    if (!clock) return "unknown";
    const { initial, increment } = clock;
    const total = initial + increment * 40;
    if (website === "Chess.com") {
        return total < 180 ? "bullet" : total <= 500 ? "blitz" : "rapid";
    }
    return total < 30
        ? "ultra_bullet"
        : total < 180
          ? "bullet"
          : total < 480
            ? "blitz"
            : total < 1500
              ? "rapid"
              : "classical";
}
