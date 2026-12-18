// Fit the shipped performance model from prepared calibration observations.
// usage: node scripts/performance/fit.mjs <calibration-dir> [--write]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.argv[2];
if (!dir) throw new Error("Expected the calibration directory");
const write = process.argv.includes("--write");

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const stdev = (values) => {
  const average = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
};
const corr = (a, b) => {
  const ma = mean(a);
  const mb = mean(b);
  return mean(a.map((value, index) => (value - ma) * (b[index] - mb))) / (stdev(a) * stdev(b));
};
const logistic = (x) => 1 / (1 + Math.exp(-x));
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);

// Time pressure weighting used by the shipped model (PRESSURE_SECONDS = 30).
const pressureWeight = (clock) =>
  clock == null || !Number.isFinite(clock) ? 1 : clamp(clock / (clock + 30), 0.05, 1);

const allObs = JSON.parse(readFileSync(join(dir, "obs2.json"), "utf8")).filter(
  (o) => o.rating != null && o.time <= 1500,
);
const games = new Map(
  JSON.parse(readFileSync(join(dir, "games-calibration.json"), "utf8")).map((game) => [
    game.key,
    game,
  ]),
);

function features(o, kind) {
  const z = (o.rating - 2000) / 1000;
  return kind === "multi"
    ? [z, 1, o.recapture, o.capture, o.choices, o.tempo, o.gap, o.gap * o.capture, o.gap * o.gap]
    : [z, 1, o.recapture, o.capture, o.choices, o.tempo];
}

// Weighted logistic regression with a small L2 penalty on every coefficient.
function fitModel(rows, kind, ridge = 0.5) {
  const n = kind === "multi" ? 9 : 6;
  let b = new Array(n).fill(0);
  for (let iteration = 0; iteration < 25; iteration++) {
    const a = Array.from({ length: n }, (_, i) => {
      const row = new Array(n + 1).fill(0);
      row[i] = ridge;
      return row;
    });
    for (const o of rows) {
      const w = o.w * pressureWeight(o.clock);
      if (w <= 0) continue;
      const x = features(o, kind);
      const p = logistic(dot(x, b));
      const h = w * p * (1 - p);
      const e = w * (o.y - p);
      for (let i = 0; i < n; i++) {
        a[i][n] += x[i] * e;
        for (let j = 0; j <= i; j++) a[i][j] += h * x[i] * x[j];
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) a[j][i] = a[i][j];
    const m = a.map((row) => row.slice());
    for (let i = 0; i < n; i++) {
      let pivot = i;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(m[k][i]) > Math.abs(m[pivot][i])) pivot = k;
      }
      [m[i], m[pivot]] = [m[pivot], m[i]];
      const f = m[i][i];
      for (let j = i; j <= n; j++) m[i][j] /= f;
      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const q = m[k][i];
        for (let j = i; j <= n; j++) m[k][j] -= q * m[i][j];
      }
    }
    const delta = m.map((row) => row[n]);
    b = b.map((value, index) => value + delta[index]);
    if (Math.max(...delta.map(Math.abs)) < 1e-7) break;
  }
  return b;
}

function modelFromCoefficients(multi, single) {
  const round = (value) => Number(value.toFixed(4));
  return {
    multi: {
      rating: round(multi[0]),
      intercept: round(multi[1]),
      recapture: round(multi[2]),
      capture: round(multi[3]),
      choices: round(multi[4]),
      tempo: round(multi[5]),
      gap: round(multi[6]),
      captureGap: round(multi[7]),
      gapSquared: round(multi[8]),
    },
    single: {
      rating: round(single[0]),
      intercept: round(single[1]),
      recapture: round(single[2]),
      capture: round(single[3]),
      choices: round(single[4]),
      tempo: round(single[5]),
    },
  };
}

const train = allObs.filter((o) => o.fold === "train");
const coefficients = {
  multi: fitModel(
    train.filter((o) => o.gap != null),
    "multi",
  ),
  single: fitModel(train, "single"),
};
const model = modelFromCoefficients(coefficients.multi, coefficients.single);

// Inference mirrors src/utils/performance.ts, including the weighted observed cost.
function infer(observations) {
  let evidence = 0;
  let observed = 0;
  const rows = [];
  for (const o of observations) {
    const w = o.w * pressureWeight(o.clock);
    const kind = o.gap != null ? "multi" : "single";
    const b = coefficients[kind];
    const x = features(o, kind);
    const offset = dot(x, b) - b[0] * x[0];
    evidence += w;
    observed += w * o.y;
    rows.push([offset, w, b[0]]);
  }
  if (evidence < 8) return null;
  let low = 0;
  let high = 3200;
  for (let iteration = 0; iteration < 24; iteration++) {
    const mid = (low + high) / 2;
    let residual = -observed - 2 * ((mid - 2100) / 1000);
    for (const [offset, w, slope] of rows) {
      residual += w / (1 + Math.exp(-(offset + slope * ((mid - 2000) / 1000))));
    }
    if (residual >= 0) low = mid;
    else high = mid;
  }
  return low;
}

function evaluate() {
  for (const fold of ["dev", "test", "external"]) {
    const singleGroups = new Map();
    const playerGroups = new Map();
    for (const o of allObs) {
      if (o.fold !== fold) continue;
      const game = games.get(o.key);
      if (!game) continue;
      const singleKey = `${o.key}:${o.mover}`;
      if (!singleGroups.has(singleKey)) singleGroups.set(singleKey, []);
      singleGroups.get(singleKey).push(o);
      const player = game.players[o.mover];
      if (!playerGroups.has(player)) playerGroups.set(player, { obs: [], ratings: [] });
      playerGroups.get(player).obs.push(o);
      playerGroups.get(player).ratings.push(o.rating);
    }
    const single = { actual: [], predicted: [] };
    for (const [key, group] of singleGroups) {
      const rating = games.get(key.split(":")[0]).ratings[Number(key.split(":")[1])];
      const predicted = infer(group);
      if (predicted === null) continue;
      single.actual.push(rating);
      single.predicted.push(predicted);
    }
    const player = { actual: [], predicted: [] };
    for (const { obs, ratings } of playerGroups.values()) {
      const predicted = infer(obs);
      if (predicted === null) continue;
      player.actual.push(mean(ratings));
      player.predicted.push(predicted);
    }
    const summarize = (actual, predicted) => {
      if (predicted.length === 0) return { n: 0 };
      return {
        n: predicted.length,
        mae: Math.round(mean(actual.map((value, i) => Math.abs(value - predicted[i])))),
        bias: Math.round(mean(predicted.map((value, i) => value - actual[i]))),
        corr: Number(corr(actual, predicted).toFixed(3)),
      };
    };
    console.log(
      fold,
      "single",
      summarize(single.actual, single.predicted),
      "player",
      summarize(player.actual, player.predicted),
    );
  }
}

console.log(JSON.stringify(model, null, 2));
evaluate();

if (write) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const output = join(root, "src/utils/performanceModel.json");
  writeFileSync(output, `${JSON.stringify(model, null, 2)}\n`);
  console.log(`Wrote ${output}`);
}
