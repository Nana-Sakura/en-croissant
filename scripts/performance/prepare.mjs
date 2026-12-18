// Rebuild the offline sample. Run from the repository root with the four
// public source files in a separate working directory (see README.md).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chess, makeUci } from "chessops";
import { makeFen } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import { makeSan, parseSan } from "chessops/san";

const dir = process.argv[2];
if (!dir) throw new Error("Expected a directory containing the calibration archives");
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 14);
const run = (bin, args) =>
  execFileSync(bin, args, { cwd: dir, maxBuffer: 120000000, encoding: "utf8" });
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const positionKey = (pos) => makeFen(pos.toSetup()).split(" ").slice(0, 3).join(" ");
const book = new Set();
for (const letter of "abcde") {
  const tsv = readFileSync("src-tauri/data/" + letter + ".tsv", "utf8");
  for (const row of tsv.trim().split("\n").slice(1)) {
    const pos = Chess.default();
    for (const san of row.split("\t")[2].trim().split(/\s+/)) {
      if (san.endsWith(".")) continue;
      const move = parseSan(pos, san);
      if (!move) break;
      pos.play(move);
      book.add(positionKey(pos));
    }
  }
}

const events = run("zstd", ["-dc", "april.zst"]).split("[Event ").slice(1);
const isYouth = (pgn) =>
  pgn.includes('[BroadcastName "FIDE World Cadet & Youth Rapid & Blitz Championships 2025 |');
const youth = events.filter(isYouth);
const world = ["blitz", "rapid"].map((speed) =>
  run("unzip", ["-p", speed + ".zip", "*.pgn"]).replace(/\[ePGN .*\]\r?\n/g, ""),
);
const ids = new Set();
for (const text of [...world, ...events]) {
  for (const match of text.matchAll(/\[(?:White|Black)FideId "(\d+)"\]/g)) ids.add(match[1]);
}
// Only validated numeric IDs enter the query. Do not retain names or birth dates.
const sql = `SET threads=2; SET memory_limit='300MB';
    SELECT month, time_control, fideid, rating FROM read_parquet('ratings.parquet')
    WHERE year=2025 AND month IN (4,12) AND time_control IN ('blitz','rapid')
    AND fideid IN (${Array.from(ids).join(",")})`;
const monthly = new Map(
  run("duckdb", ["-csv", "-noheader", ":memory:", sql])
    .trim()
    .split("\n")
    .map((row) => {
      const [month, speed, id, rating] = row.split(",");
      return [month + "-" + speed + "-" + id, Number(rating)];
    }),
);
// Keep comments: they carry the per-move clock ([%clk h:mm:ss]) used for
// time-pressure features. The invalidity checks below only look at headers
// and SAN, so comments cannot admit a game.
const parse = (pgn) => parsePgn(pgn);
const selected = [];
const used = new Set();
// Effective time uses the same "initial + 40 * increment" convention as the
// app's performanceTempo(). Headers come as "60+30", "3+2" or
// "15 mins + 10 secs increment".
function timeControlSeconds(text) {
  const match = /(\d+)([^+\d]*)\+\s*(\d+)/.exec(text);
  if (!match) return null;
  const first = Number(match[1]);
  const minutes = /min/i.test(match[2]) || first < 300;
  const base = minutes ? first * 60 : first;
  const inc = Number(match[3]);
  return { base, inc, time: base + 40 * inc };
}
function entry(game, month, time, external = false) {
  const h = game.headers;
  if (h.get("Result") === "*" || h.has("FEN") || (h.get("Variant") ?? "Standard") !== "Standard")
    return;
  const ids = ["White", "Black"].map((side) => h.get(side + "FideId"));
  if (ids.some((id) => !id || used.has(id))) return;
  const control = timeControlSeconds(h.get("TimeControl") ?? "");
  const effective = control?.time ?? time;
  const speed = effective >= 480 ? "rapid" : "blitz";
  const tags = ["White", "Black"].map((side) => Number(h.get(side + "Elo")));
  const ratings = ids.map((id) => monthly.get(month + "-" + speed + "-" + id) ?? null);
  if (external ? !ratings.every(Boolean) : !tags.every((r) => r >= 1400 && r <= 3100)) return;
  const sans = [],
    clocks = [];
  for (const node of game.moves.mainline()) {
    sans.push(node.san);
    let clock = null;
    for (const comment of node.comments ?? []) {
      const match = /\[%clk (\d+):(\d+):(\d+)\]/.exec(comment);
      if (match) clock = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    }
    clocks.push(clock);
  }
  if (sans.length < 24 || sans.length > 200) return;
  const order = hash(
    (external ? "" : speed) +
      ids.map((id) => (external ? hash(id) : id)).join("/") +
      sans.join(" "),
  );
  return {
    ids,
    tags,
    ratings,
    sans,
    clocks,
    base: control?.base ?? null,
    inc: control?.inc ?? null,
    time: effective,
    order,
  };
}

function add(g, fold) {
  const pos = Chess.default(),
    moves = [],
    skip = [];
  let terminal = false;
  for (const text of g.sans) {
    const m = parseSan(pos, text);
    if (!m) return;
    const san = makeSan(pos, m);
    let uci = makeUci(m);
    if (san.startsWith("O-O"))
      uci =
        uci.slice(0, 2) +
        (san.startsWith("O-O-O") ? "c" : "g") +
        (pos.turn === "white" ? "1" : "8");
    pos.play(m);
    skip.push(moves.length < 50 && book.has(positionKey(pos)));
    moves.push(uci);
    terminal = pos.isEnd();
  }
  selected.push({
    key: hash(moves.join(" ")),
    fold,
    players: g.ids.map(hash),
    ratings: g.ratings,
    time: g.time,
    base: g.base,
    inc: g.inc,
    clocks: g.clocks,
    moves,
    book: skip,
    terminal,
  });
  for (const id of g.ids) used.add(id);
}

// Assign IDs (not games or moves) in rating order, then keep only games
// between two members of the same split. Caps favour less common bands.
function sample(entries) {
  const ratings = new Map();
  for (const g of entries)
    g.ids.forEach((id, i) => {
      if (!ratings.has(id)) ratings.set(id, g.tags[i]);
    });
  const ordered = Array.from(ratings.keys()).sort(
    (a, b) => ratings.get(a) - ratings.get(b) || compare(hash(a), hash(b)),
  );
  const groups = new Map(
    ordered.map((id, i) => [id, ["train", "train", "train", "dev", "test"][i % 5]]),
  );
  const counts = new Map();
  for (const g of entries.sort((a, b) => compare(a.order, b.order))) {
    const fold = groups.get(g.ids[0]);
    if (groups.get(g.ids[1]) !== fold) continue;
    const keys = g.ids.map((id) => g.time + "-" + id);
    if (
      fold === "train" &&
      keys.every((key, i) => (counts.get(key) ?? 0) >= (g.tags[i] < 2100 ? 6 : 3))
    )
      continue;
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    add(g, fold);
  }
}
sample(
  world
    .flatMap((pgn, i) => parse(pgn).map((game) => entry(game, 12, i === 0 ? 260 : 1300)))
    .filter(Boolean),
);
sample(
  ["Blitz", "Rapid"]
    .flatMap((name, i) => {
      const pgn = youth
        .filter((s) => s.includes("| " + name + " "))
        .map((s) => "[Event " + s)
        .join("\n\n");
      return parse(pgn).map((game) => entry(game, 4, i === 0 ? 420 : 1100));
    })
    .filter(Boolean),
);

// Unrelated broadcasts provide a second, cross-tournament evaluation.
// Use at most one game per player, with both monthly ratings available.
const external = [];
for (const text of events) {
  if (isYouth(text) || !text.includes('[Date "2025.04.')) continue;
  const tc = text.match(
    /\[TimeControl "(3|5|10|12|15|20|25|180|300|600|720|900|1200|1500)\+(\d+)"\]/,
  );
  if (!tc || /\[BroadcastName "[^\n]*960/.test(text)) continue;
  const time = Number(tc[1]) * (Number(tc[1]) <= 25 ? 60 : 1) + 40 * Number(tc[2]);
  if (time < 180 || time > 1500) continue;
  const game = parse("[Event " + text)[0];
  const g = game && entry(game, 4, time, true);
  if (g) external.push(g);
}
for (const g of external.sort((a, b) => compare(a.order, b.order))) {
  if (!g.ids.some((id) => used.has(id))) add(g, "external");
}
if (new Set(selected.map((g) => g.key)).size !== selected.length) throw new Error("Duplicate game");
for (const fold of ["train", "dev", "test", "external"]) {
  const rows = selected.filter((g) => g.fold === fold);
  console.log(fold, rows.length, "games", new Set(rows.flatMap((g) => g.players)).size, "players");
}
writeFileSync(join(dir, "games-calibration.json"), JSON.stringify(selected));
