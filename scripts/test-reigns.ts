/**
 * Sanity harness for reign/top-5 records (run: npx tsx scripts/test-reigns.ts).
 * Replays the real seed data and checks that career-high rank and the
 * days-at-#1 / days-in-top-5 records agree: touching a spot mid-day, even
 * briefly, counts for at least one day and one stint.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { replay, RATED_MIN } from "../src/lib/elo";
import { standingsFor } from "../src/lib/records";
import type { Match } from "../src/types";

const here = dirname(fileURLToPath(import.meta.url));
type SeedRow = [string, string, string, number, (string | null)?, (string | null)?];
const rows: SeedRow[] = JSON.parse(
  readFileSync(join(here, "../src/data/seed-matches.json"), "utf8"),
);

const matches: Match[] = rows.map((r, i) => ({
  id: `seed-${i}`,
  seq: i + 1,
  date: r[0],
  player1: r[1],
  player2: r[2],
  winner: r[3] as 1 | 2,
  score: r[4] ?? null,
  tournament: r[5] ?? null,
}));

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const { stats, enriched } = replay(matches);
console.log(`Seed: ${matches.length} matches, latest date ${matches.map((m) => m.date).sort().at(-1)}`);

const { reigns, topFive } = standingsFor(enriched);

// Every player whose career-high rank is #1 must own a reign record
for (const s of stats.values()) {
  if (s.played < RATED_MIN) continue;
  if (s.bestRank === 1) {
    const r = reigns.find((x) => x.player === s.name);
    check(
      `${s.name}: career-high #1 (${s.bestRankDate}) ⇒ reign exists`,
      !!r && r.days >= 1 && r.spans.length >= 1,
      r ? `${r.days} days over ${r.spans.length} stint(s)` : "no reign record",
    );
  }
  if (s.bestRank <= 5 && s.bestRank !== Number.MAX_SAFE_INTEGER) {
    const t = topFive.find((x) => x.player === s.name);
    check(
      `${s.name}: career-high #${s.bestRank} ⇒ top-5 days recorded`,
      !!t && t.days >= 1,
      t ? `${t.days} days` : "no top-5 record",
    );
  }
}

// Structural invariants on every span
for (const r of reigns) {
  check(
    `${r.player}: reign spans chronological, each ≥ 1 day, total matches headline`,
    r.spans.every((sp, i) => sp.days >= 1 && (i === 0 || sp.start >= r.spans[i - 1].start)) &&
      r.spans.reduce((sum, sp) => sum + sp.days, 0) === r.days &&
      r.spans.length === r.reigns,
    `${r.days} days, ${r.reigns} stint(s)`,
  );
}

console.log("\nReigns (most days at #1):");
for (const r of reigns) {
  console.log(
    `  ${r.player}: ${r.days} days, ${r.reigns} stint(s)${r.current ? " [current]" : ""}` +
      ` — ${r.spans.map((s) => `${s.start}→${s.end ?? "now"} (${s.days}d)`).join(", ")}`,
  );
}

process.exit(failures ? 1 : 0);
