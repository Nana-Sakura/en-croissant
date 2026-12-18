// Offline only. One engine, one thread. Each completed game can be reused.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [dir, engine] = process.argv.slice(2);
if (!dir || !engine)
  throw new Error("Expected the calibration directory and a Stockfish executable");
const games = JSON.parse(readFileSync(join(dir, "games-calibration.json"), "utf8"));
const path = join(dir, "d12-calibration.jsonl");
const completed = new Set(
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((row) => JSON.parse(row).key)
    : [],
);
const sf = spawn(engine, [], { stdio: ["pipe", "pipe", "inherit"] });
const output = createInterface({ input: sf.stdout })[Symbol.asyncIterator]();
const send = (cmd) => sf.stdin.write(cmd + "\n");
async function until(prefix, onLine) {
  for (;;) {
    const { value, done } = await output.next();
    if (done) throw new Error("Engine exited before " + prefix);
    if (value.startsWith(prefix)) return;
    onLine?.(value);
  }
}
async function search(moves) {
  send("position startpos moves " + moves.join(" "));
  send("go depth 12");
  let result;
  await until("bestmove", (line) => {
    const match = line.match(
      /^info depth (\d+).*?multipv (\d+) score (cp|mate) (-?\d+) nodes \d+.*? pv (\w+)/,
    );
    if (!match) return;
    const [, depth, rank, type, score, uci] = match;
    if (rank === "1") result = [Number(depth)];
    if (result?.length === Number(rank) && result[0] === Number(depth))
      result.push([uci, type === "cp" ? Number(score) : "#" + score]);
  });
  if (!result || result[0] !== 12) throw new Error("Missing depth-12 score");
  return result;
}
try {
  send("uci");
  await until("uciok");
  for (const [name, value] of [
    ["Threads", 1],
    ["Hash", 16],
    ["MultiPV", 3],
  ])
    send("setoption name " + name + " value " + value);
  for (const { key, moves, book, terminal } of games) {
    if (completed.has(key)) continue;
    send("ucinewgame");
    send("isready");
    await until("readyok");
    const lines = Array(moves.length + 1).fill(null);
    for (let j = moves.length; j >= 0; j--) {
      if (j === moves.length && terminal) continue;
      // Keep both ends of each non-book decision.
      if ((!j || book[j - 1]) && (j === moves.length || book[j])) continue;
      lines[j] = await search(moves.slice(0, j));
    }
    appendFileSync(path, JSON.stringify({ key, lines }) + "\n");
    completed.add(key);
    if (completed.size % 25 === 0) console.log(completed.size, "/", games.length);
  }
} finally {
  sf.stdin.end("quit\n");
}
