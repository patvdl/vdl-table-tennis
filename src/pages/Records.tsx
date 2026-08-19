import { Fragment, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMatches } from "../store/matches";
import { useAuth } from "../store/auth";
import { computeRecords } from "../lib/records";
import type { RankSpan, StreakRecord } from "../lib/records";
import type { SetRecordEntry } from "../types";

/** A longest-set row: an admin-entered record, or one derived from a match score */
type SetRow = SetRecordEntry & { derived?: boolean };
import { RATED_MIN } from "../lib/elo";
import { formatDate, pct, round0 } from "../lib/format";
import Avatar from "../components/Avatar";
import Crown from "../components/Crown";
import PlayerName from "../components/PlayerName";
import PlayerCombo from "../components/PlayerCombo";

/** "33-31" → { w: 33, l: 31, total: 64 }; null when it isn't a points score */
function parseSetPoints(score: string): { w: number; l: number; total: number } | null {
  const m = score.trim().match(/^(\d{1,3})\s*[-–]\s*(\d{1,3})$/);
  if (!m) return null;
  const w = Number(m[1]);
  const l = Number(m[2]);
  return { w, l, total: w + l };
}

const TOP_N = 5;
const MAX_N = 10;

function PlayerLink({ name }: { name: string }) {
  return (
    <Link className="player-link" to={`/player/${encodeURIComponent(name)}`}>
      <PlayerName name={name} />
    </Link>
  );
}

function Hero({
  player,
  value,
  valueClass,
  context,
}: {
  player: string;
  value: string;
  valueClass?: string;
  context: string;
}) {
  return (
    <div className="record-hero">
      <Avatar player={player} size={64} />
      <div>
        <div className={`record-value ${valueClass ?? ""}`}>{value}</div>
        <div className="record-context">
          <PlayerLink name={player} /> · {context}
        </div>
      </div>
    </div>
  );
}

/** Keep only each player's first (= best, lists are sorted) entry */
function bestPerPlayer(list: StreakRecord[]): StreakRecord[] {
  const seen = new Set<string>();
  return list.filter((s) => (seen.has(s.player) ? false : (seen.add(s.player), true)));
}

export default function Records() {
  const { replayResult, sets, addSetRecord, removeSetRecord } = useMatches();
  const { role } = useAuth();
  const records = useMemo(() => computeRecords(replayResult.enriched), [replayResult]);

  // Longest sets, most points played first, split by what the set was
  // played to. First-to-11 sets are purely admin-entered; the first-to-21
  // list also pulls straight from the match log — a match recorded with a
  // points score (winner on 21+, e.g. 29-27) was a single set to 21.
  const derived21 = useMemo<SetRow[]>(() => {
    const key = (date: string, winner: string, loser: string, score: string) => {
      const p = parseSetPoints(score);
      return `${date}|${winner}|${loser}|${p ? `${p.w}-${p.l}` : score}`;
    };
    const manual = new Set(sets.map((s) => key(s.date, s.winner, s.loser, s.score)));
    return replayResult.enriched
      .filter((m) => {
        if (!m.score) return false;
        const p = parseSetPoints(m.score);
        return (
          p !== null &&
          p.w >= 21 &&
          !manual.has(key(m.date, m.winnerName, m.loserName, m.score))
        );
      })
      .map((m) => ({
        id: `match-${m.id}`,
        date: m.date,
        winner: m.winnerName,
        loser: m.loserName,
        score: m.score!,
        target: 21 as const,
        derived: true,
      }));
  }, [replayResult, sets]);

  const sortSets = (list: SetRow[]) =>
    [...list].sort((a, b) => {
      const pa = parseSetPoints(a.score);
      const pb = parseSetPoints(b.score);
      return (
        (pb?.total ?? 0) - (pa?.total ?? 0) ||
        (pb?.w ?? 0) - (pa?.w ?? 0) ||
        a.date.localeCompare(b.date)
      );
    });
  const longSets11 = useMemo(
    () => sortSets(sets.filter((s) => s.target === 11)),
    [sets],
  );
  const longSets21 = useMemo(
    () => sortSets([...sets.filter((s) => s.target === 21), ...derived21]),
    [sets, derived21],
  );

  const [showAddSet, setShowAddSet] = useState<null | "21" | "11">(null);
  const [setWinner, setSetWinner] = useState("");
  const [setLoser, setSetLoser] = useState("");
  const [setScore, setSetScore] = useState("");
  const [setDate, setSetDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [setBusy, setSetBusy] = useState(false);
  const [setErr, setSetErr] = useState<string | null>(null);

  const submitSet = async (e: FormEvent) => {
    e.preventDefault();
    setSetErr(null);
    const winner = setWinner.trim();
    const loser = setLoser.trim();
    const points = parseSetPoints(setScore);
    if (!winner || !loser) {
      setSetErr("Pick both players.");
      return;
    }
    if (winner.toLowerCase() === loser.toLowerCase()) {
      setSetErr("Winner and loser must be different players.");
      return;
    }
    if (!points) {
      setSetErr("Score must be points like 33-31 (winner first).");
      return;
    }
    if (points.w <= points.l) {
      setSetErr("The winner's points come first, so they must be higher.");
      return;
    }
    const target = showAddSet === "11" ? 11 : 21;
    if (points.w < target) {
      setSetErr(`A first-to-${target} set needs the winner on at least ${target} points.`);
      return;
    }
    setSetBusy(true);
    try {
      await addSetRecord({
        date: setDate,
        winner,
        loser,
        score: `${points.w}-${points.l}`,
        target,
      });
      setSetWinner("");
      setSetLoser("");
      setSetScore("");
      setShowAddSet(null);
    } catch (err) {
      setSetErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSetBusy(false);
    }
  };

  const deleteSet = async (id: string, label: string) => {
    if (!confirm(`Delete the set ${label}?`)) return;
    try {
      await removeSetRecord(id);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  // Best-per-player reads better as the default — otherwise one dominant
  // player's runs can fill the whole top 5.
  const [uniqueWins, setUniqueWins] = useState(true);
  const [uniqueLosses, setUniqueLosses] = useState(true);
  const [expandedKiller, setExpandedKiller] = useState<string | null>(null);
  const [expandedReign, setExpandedReign] = useState<string | null>(null);
  const [expandedTopFive, setExpandedTopFive] = useState<string | null>(null);
  const [expandedWinRun, setExpandedWinRun] = useState<number | null>(null);
  const [expandedLossRun, setExpandedLossRun] = useState<number | null>(null);
  const [selYear, setSelYear] = useState<number | null>(null);
  const [potyOpen, setPotyOpen] = useState(false);
  /** Player whose season is spotlighted in the PoTY hero (null = the winner) */
  const [potySpotlight, setPotySpotlight] = useState<string | null>(null);
  const [potyAll, setPotyAll] = useState(false);
  const [moreCards, setMoreCards] = useState<Record<string, boolean>>({});

  const shown = (key: string) => (moreCards[key] ? MAX_N : TOP_N);
  const seeMore = (key: string, total: number) =>
    total > TOP_N ? (
      <div style={{ marginTop: 10, textAlign: "center" }}>
        <button
          className="btn ghost"
          style={{ padding: "4px 16px", fontSize: 12 }}
          onClick={() => setMoreCards((m) => ({ ...m, [key]: !m[key] }))}
        >
          {moreCards[key] ? "See less" : `See more (top ${Math.min(total, MAX_N)})`}
        </button>
      </div>
    ) : null;

  // Deep link from crown icons: /records?year=2024
  const [searchParams] = useSearchParams();
  const urlYear = searchParams.get("year");
  useEffect(() => {
    if (urlYear) {
      setSelYear(Number(urlYear));
      setPotySpotlight(null);
    }
  }, [urlYear]);

  const seasons = records.seasons;
  const season =
    seasons.find((s) => s.year === selYear) ?? seasons[seasons.length - 1] ?? null;
  const poty = season?.winner ?? null;

  // "View season" swaps the hero (and stat tiles) to any player in the list
  const spotlightStats =
    season && potySpotlight
      ? ([...season.standings, ...season.unranked].find((s) => s.player === potySpotlight) ??
        null)
      : null;
  const featured = spotlightStats ?? poty;
  const featuredRank =
    season && featured
      ? season.standings.findIndex((s) => s.player === featured.player) + 1
      : 0; // 0 = played but never rated that year
  const featuredIsWinner = featured !== null && poty !== null && featured.player === poty.player;
  const potyRows = season
    ? potyAll
      ? [...season.standings, ...season.unranked]
      : season.standings.slice(0, 10)
    : [];

  const winList = uniqueWins ? bestPerPlayer(records.winStreaks) : records.winStreaks;
  const lossList = uniqueLosses ? bestPerPlayer(records.lossStreaks) : records.lossStreaks;

  const topWin = records.winStreaks[0];
  const topLoss = records.lossStreaks[0];
  const topUpset = records.upsets[0];
  const topHigh = records.highest[0];
  const topLow = records.lowest[0];
  const topReign = records.reigns[0];
  const topFive = records.topFive[0];
  const topKiller = records.giantKillers[0];
  const killerLeaders = topKiller
    ? records.giantKillers.filter((g) => g.wins === topKiller.wins)
    : [];

  const streakWhen = (s: { start: string; end: string | null }) =>
    `${formatDate(s.start)} → ${s.end ? formatDate(s.end) : "still active"}`;

  const spanLine = (s: RankSpan) =>
    s.end === s.start
      ? `${formatDate(s.start)} · 1 day`
      : `${formatDate(s.start)} → ${s.end ? formatDate(s.end) : "present"} · ${s.days} ${
          s.days === 1 ? "day" : "days"
        }`;

  const longestSetCard = (
    title: string,
    key: "21" | "11",
    list: SetRow[],
    placeholder: string,
  ) => (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        {role === "admin" && (
          <button
            className="btn ghost"
            style={{ padding: "4px 14px", fontSize: 12 }}
            onClick={() => {
              setShowAddSet(showAddSet === key ? null : key);
              setSetErr(null);
            }}
          >
            {showAddSet === key ? "Cancel" : "+ Add set"}
          </button>
        )}
      </div>
      <p className="sub">
        {key === "21"
          ? "The longest first-to-21 sets by points played. Matches recorded " +
            "with a points score count automatically; more can be added here."
          : "The longest first-to-11 sets by points played, entered here as " +
            "they happen."}
      </p>

      {showAddSet === key && role === "admin" && (
        <form
          onSubmit={submitSet}
          style={{
            display: "flex",
            gap: 12,
            flexWrap: "wrap",
            alignItems: "flex-end",
            marginBottom: 16,
          }}
        >
          <div style={{ minWidth: 160, flex: "1 1 160px" }}>
            <label className="field">Set winner</label>
            <PlayerCombo value={setWinner} onChange={setSetWinner} placeholder="Winner" />
          </div>
          <div style={{ minWidth: 160, flex: "1 1 160px" }}>
            <label className="field">Set loser</label>
            <PlayerCombo value={setLoser} onChange={setSetLoser} placeholder="Loser" />
          </div>
          <div style={{ width: 130 }}>
            <label className="field">Set score</label>
            <input
              value={setScore}
              onChange={(e) => setSetScore(e.target.value)}
              placeholder={placeholder}
              inputMode="numeric"
            />
          </div>
          <div style={{ width: 170 }}>
            <label className="field">Date</label>
            <input
              type="date"
              value={setDate}
              onChange={(e) => setSetDate(e.target.value)}
              max={new Date().toISOString().slice(0, 10)}
            />
          </div>
          <button className="btn" type="submit" disabled={setBusy}>
            {setBusy ? "Saving…" : "Save set"}
          </button>
          {setErr && (
            <span style={{ color: "var(--red)", fontSize: 13, flexBasis: "100%" }}>
              {setErr}
            </span>
          )}
        </form>
      )}

      {list.length > 0 ? (
        <>
          <Hero
            player={list[0].winner}
            value={list[0].score}
            context={`beat ${list[0].loser} · ${formatDate(list[0].date)} · ${
              parseSetPoints(list[0].score)?.total ?? 0
            } points played`}
          />
          <div className="table-wrap">
            <table>
              <tbody>
                {list.slice(0, shown(`sets${key}`)).map((s, i) => (
                  <tr key={s.id}>
                    <td className="rank-cell">{i + 1}</td>
                    <td>
                      <PlayerLink name={s.winner} />{" "}
                      <span style={{ color: "var(--text-dim)" }}>beat</span>{" "}
                      <PlayerLink name={s.loser} />
                    </td>
                    <td className="num" style={{ fontFamily: "var(--mono)" }}>
                      {s.score}
                    </td>
                    <td className="num" style={{ color: "var(--text-dim)" }}>
                      {parseSetPoints(s.score)?.total ?? "—"} pts
                    </td>
                    <td style={{ color: "var(--text-dim)" }}>{formatDate(s.date)}</td>
                    {role === "admin" && (
                      <td style={{ textAlign: "right" }}>
                        {/* Derived rows live in the match log — edit the match instead */}
                        {!s.derived && (
                          <button
                            className="btn ghost"
                            style={{ padding: "2px 10px", fontSize: 11 }}
                            onClick={() =>
                              deleteSet(s.id, `${s.winner} ${s.score} ${s.loser}`)
                            }
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {seeMore(`sets${key}`, list.length)}
        </>
      ) : (
        <p className="sub">
          No sets recorded yet.
          {role === "admin" && " Use “+ Add set” when one happens."}
        </p>
      )}
    </div>
  );

  return (
    <div className="records-grid">
      {season && (
        <div className="card records-span">
          <div className="card-head">
            <h2>Player of the Year</h2>
            <select
              className="select-compact"
              value={season.year}
              onChange={(e) => {
                setSelYear(Number(e.target.value));
                setPotySpotlight(null);
                setPotyAll(false);
              }}
            >
              {[...seasons].reverse().map((s) => (
                <option key={s.year} value={s.year}>
                  {s.year}
                  {s.inProgress ? " — in progress" : ""}
                </option>
              ))}
            </select>
          </div>
          {potyOpen && (
            <p className="sub">
              Judged on the whole season, quality over quantity: win rate and time spent
              at #1 and in the top 5 carry the most weight, then peak rating, with quality
              of wins (beating top-5 and #1 ranked players) and win count behind them.
              Every rated player who played that year is in the race.
              {season.inProgress &&
                " This season is still in progress — the race can change with every match."}
            </p>
          )}

          {featured && (
            <>
              <div className="record-hero" style={{ marginTop: potyOpen ? 0 : 12 }}>
                <div style={{ position: "relative" }}>
                  <Avatar player={featured.player} size={96} />
                  {featuredIsWinner && (
                    <span
                      style={{
                        position: "absolute",
                        top: -15,
                        left: -7,
                        transform: "rotate(-24deg)",
                        lineHeight: 0,
                      }}
                      aria-hidden
                    >
                      <Crown size={30} />
                    </span>
                  )}
                </div>
                <div>
                  <div className="record-context">
                    {featuredIsWinner ? (
                      <>
                        🏆 Player of the Year {season.year}
                        {season.inProgress && " · so far"}
                      </>
                    ) : featuredRank > 0 ? (
                      <>
                        {season.year} season · #{featuredRank} in the race
                      </>
                    ) : (
                      <>{season.year} season · unrated</>
                    )}
                  </div>
                  <div className="record-value" style={{ fontSize: 30 }}>
                    <PlayerLink name={featured.player} />
                  </div>
                  <div className="record-context">
                    {featuredRank > 0
                      ? `season score ${featured.score} / 100`
                      : "not rated that season — no score"}
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 4, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  className="btn ghost"
                  style={{ padding: "4px 16px", fontSize: 12 }}
                  onClick={() => {
                    if (potyOpen) {
                      setPotySpotlight(null);
                      setPotyAll(false);
                    }
                    setPotyOpen((v) => !v);
                  }}
                >
                  {potyOpen ? "See less" : "See more"}
                </button>
                {spotlightStats && !featuredIsWinner && (
                  <button
                    className="btn ghost"
                    style={{ padding: "4px 16px", fontSize: 12 }}
                    onClick={() => setPotySpotlight(null)}
                  >
                    Back to the winner
                  </button>
                )}
              </div>

              {potyOpen && (
              <>
              <div className="stat-grid" style={{ marginBottom: 16, marginTop: 16 }}>
                <div className="stat-tile">
                  <div className="label">Record</div>
                  <div className="value">
                    <span style={{ color: "var(--green)" }}>{featured.wins}</span>–
                    <span style={{ color: "var(--red)" }}>{featured.losses}</span>
                  </div>
                  <div className="hint">{pct(featured.winPct)} win rate</div>
                </div>
                <div className="stat-tile">
                  <div className="label">Days at #1</div>
                  <div className="value">{featured.daysAtNo1}</div>
                  <div className="hint">during {season.year}</div>
                </div>
                <div className="stat-tile">
                  <div className="label">Days in top 5</div>
                  <div className="value">{featured.daysTop5}</div>
                  <div className="hint">during {season.year}</div>
                </div>
                <div className="stat-tile">
                  <div className="label">Top-5 wins</div>
                  <div className="value">{featured.topFiveWins}</div>
                  <div className="hint">
                    {featured.no1Wins} of {featured.no1Played} over the #1
                  </div>
                </div>
                <div className="stat-tile">
                  <div className="label">Best win</div>
                  {featured.bestWin ? (
                    <>
                      <div className="value">#{featured.bestWin.opponentRank}</div>
                      <div className="hint">
                        beat <PlayerName name={featured.bestWin.opponent} /> ·{" "}
                        {formatDate(featured.bestWin.date)}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="value">—</div>
                      <div className="hint">no ranked wins</div>
                    </>
                  )}
                </div>
                <div className="stat-tile">
                  <div className="label">Peak rating</div>
                  <div className="value">
                    {featured.peakRating !== null ? round0(featured.peakRating) : "—"}
                  </div>
                  <div className="hint">highest during {season.year}</div>
                </div>
                <div className="stat-tile">
                  <div className="label">{season.inProgress ? "Current rank" : "Year-end rank"}</div>
                  <div className="value">
                    {featured.endRank !== null ? `#${featured.endRank}` : "—"}
                  </div>
                  <div className="hint">
                    {featured.endRating !== null
                      ? `rating ${round0(featured.endRating)}`
                      : "unranked"}
                  </div>
                </div>
              </div>

              <div className="table-wrap pin-2">
                <table>
                  <thead>
                    <tr>
                      <th />
                      <th>Player</th>
                      <th className="num">Record</th>
                      <th className="num">Win %</th>
                      <th className="num">Top-5 wins</th>
                      <th className="num">Days at #1</th>
                      <th className="num">Score</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {potyRows.map((s, i) => {
                      const isRanked = i < season.standings.length;
                      const isSpotlit = featured.player === s.player;
                      return (
                        <tr
                          key={s.player}
                          style={isSpotlit ? { background: "rgba(255, 255, 255, 0.04)" } : undefined}
                        >
                          <td className="rank-cell">{isRanked ? i + 1 : "—"}</td>
                          <td>
                            <PlayerLink name={s.player} />
                          </td>
                          <td className="num" style={{ fontFamily: "var(--mono)" }}>
                            {s.wins}–{s.losses}
                          </td>
                          <td className="num">{pct(s.winPct)}</td>
                          <td className="num">{s.topFiveWins}</td>
                          <td className="num">{s.daysAtNo1}</td>
                          <td className="num" style={{ fontFamily: "var(--mono)" }}>
                            {isRanked ? s.score : "—"}
                          </td>
                          <td style={{ textAlign: "right" }}>
                            <button
                              className="btn ghost"
                              style={{ padding: "2px 10px", fontSize: 11 }}
                              onClick={() =>
                                setPotySpotlight(potySpotlight === s.player ? null : s.player)
                              }
                            >
                              {isSpotlit ? "Viewing" : "View season"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {(season.standings.length > 10 || season.unranked.length > 0) && (
                <div style={{ marginTop: 10, textAlign: "center" }}>
                  <button
                    className="btn ghost"
                    style={{ padding: "4px 16px", fontSize: 12 }}
                    onClick={() => setPotyAll((v) => !v)}
                  >
                    {potyAll
                      ? "See top 10"
                      : `See all (${season.standings.length + season.unranked.length} players)`}
                  </button>
                </div>
              )}
              </>
              )}
            </>
          )}
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>Longest win streak</h2>
          <button
            className="btn ghost"
            style={{ padding: "3px 10px", fontSize: 11 }}
            onClick={() => {
              setUniqueWins((v) => !v);
              setExpandedWinRun(null);
            }}
          >
            {uniqueWins ? "Show every streak" : "Best per player"}
          </button>
        </div>
        <p className="sub">
          {uniqueWins
            ? "Each player's single best run of consecutive wins."
            : "Most consecutive wins against anyone. Every run counts on its own, so one player can hold several spots."}
        </p>
        {topWin ? (
          <>
            <Hero
              player={topWin.player}
              value={`${topWin.length} wins`}
              valueClass="delta-up"
              context={streakWhen(topWin)}
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {winList.slice(0, shown("winStreak")).map((s, i) => (
                    <Fragment key={i}>
                      <tr>
                        <td className="rank-cell">{i + 1}</td>
                        <td>
                          <PlayerLink name={s.player} />
                        </td>
                        <td className="num">
                          <span className="badge up">W{s.length}</span>
                        </td>
                        <td style={{ color: "var(--text-dim)" }}>{streakWhen(s)}</td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn ghost"
                            style={{ padding: "2px 10px", fontSize: 11 }}
                            onClick={() => setExpandedWinRun(expandedWinRun === i ? null : i)}
                          >
                            {expandedWinRun === i ? "Hide" : "Details"}
                          </button>
                        </td>
                      </tr>
                      {expandedWinRun === i && (
                        <tr>
                          <td />
                          <td colSpan={4}>
                            <div
                              style={{
                                display: "grid",
                                gap: 4,
                                padding: "2px 0 10px",
                                fontSize: 13,
                                color: "var(--text-dim)",
                              }}
                            >
                              {s.matches.map((m, j) => (
                                <div key={m.id}>
                                  <span className="rank-cell">{j + 1}.</span>{" "}
                                  {formatDate(m.date)} — beat{" "}
                                  <PlayerLink
                                    name={m.player1 === s.player ? m.player2 : m.player1}
                                  />
                                  {m.score ? ` ${m.score}` : ""}
                                  {m.tournament && (
                                    <span
                                      className="badge gold"
                                      style={{ marginLeft: 8, fontSize: 11 }}
                                    >
                                      🏆 {m.tournament}
                                    </span>
                                  )}
                                </div>
                              ))}
                              <div
                                style={{
                                  borderTop: "1px solid var(--border)",
                                  paddingTop: 6,
                                  marginTop: 2,
                                }}
                              >
                                {s.endedBy ? (
                                  <>
                                    <span className="badge down" style={{ marginRight: 8 }}>
                                      streak ended
                                    </span>
                                    {formatDate(s.endedBy.date)} — lost to{" "}
                                    <PlayerLink name={s.endedBy.winnerName} />
                                    {s.endedBy.score ? ` ${s.endedBy.score}` : ""}
                                    {s.endedBy.tournament && (
                                      <span
                                        className="badge gold"
                                        style={{ marginLeft: 8, fontSize: 11 }}
                                      >
                                        🏆 {s.endedBy.tournament}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="badge up">streak still active</span>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("winStreak", winList.length)}
          </>
        ) : (
          <p className="sub">No matches yet.</p>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Longest losing streak</h2>
          <button
            className="btn ghost"
            style={{ padding: "3px 10px", fontSize: 11 }}
            onClick={() => {
              setUniqueLosses((v) => !v);
              setExpandedLossRun(null);
            }}
          >
            {uniqueLosses ? "Show every streak" : "Best per player"}
          </button>
        </div>
        <p className="sub">
          {uniqueLosses
            ? "Each player's single worst run of consecutive losses."
            : "Most consecutive losses against anyone. Every run counts on its own, so one player can hold several spots."}
        </p>
        {topLoss ? (
          <>
            <Hero
              player={topLoss.player}
              value={`${topLoss.length} losses`}
              valueClass="delta-down"
              context={streakWhen(topLoss)}
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {lossList.slice(0, shown("lossStreak")).map((s, i) => (
                    <Fragment key={i}>
                      <tr>
                        <td className="rank-cell">{i + 1}</td>
                        <td>
                          <PlayerLink name={s.player} />
                        </td>
                        <td className="num">
                          <span className="badge down">L{s.length}</span>
                        </td>
                        <td style={{ color: "var(--text-dim)" }}>{streakWhen(s)}</td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn ghost"
                            style={{ padding: "2px 10px", fontSize: 11 }}
                            onClick={() => setExpandedLossRun(expandedLossRun === i ? null : i)}
                          >
                            {expandedLossRun === i ? "Hide" : "Details"}
                          </button>
                        </td>
                      </tr>
                      {expandedLossRun === i && (
                        <tr>
                          <td />
                          <td colSpan={4}>
                            <div
                              style={{
                                display: "grid",
                                gap: 4,
                                padding: "2px 0 10px",
                                fontSize: 13,
                                color: "var(--text-dim)",
                              }}
                            >
                              {s.matches.map((m, j) => (
                                <div key={m.id}>
                                  <span className="rank-cell">{j + 1}.</span>{" "}
                                  {formatDate(m.date)} — lost to{" "}
                                  <PlayerLink name={m.winnerName} />
                                  {m.score ? ` ${m.score}` : ""}
                                  {m.tournament && (
                                    <span
                                      className="badge gold"
                                      style={{ marginLeft: 8, fontSize: 11 }}
                                    >
                                      🏆 {m.tournament}
                                    </span>
                                  )}
                                </div>
                              ))}
                              <div
                                style={{
                                  borderTop: "1px solid var(--border)",
                                  paddingTop: 6,
                                  marginTop: 2,
                                }}
                              >
                                {s.endedBy ? (
                                  <>
                                    <span className="badge up" style={{ marginRight: 8 }}>
                                      streak ended
                                    </span>
                                    {formatDate(s.endedBy.date)} — beat{" "}
                                    <PlayerLink name={s.endedBy.loserName} />
                                    {s.endedBy.score ? ` ${s.endedBy.score}` : ""}
                                    {s.endedBy.tournament && (
                                      <span
                                        className="badge gold"
                                        style={{ marginLeft: 8, fontSize: 11 }}
                                      >
                                        🏆 {s.endedBy.tournament}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="badge down">streak still active</span>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("lossStreak", lossList.length)}
          </>
        ) : (
          <p className="sub">No matches yet.</p>
        )}
      </div>

      <div className="card">
        <h2>Most days at #1</h2>
        <p className="sub">Total days spent holding the top spot on the leaderboard.</p>
        {topReign ? (
          <>
            <Hero
              player={topReign.player}
              value={`${topReign.days} days`}
              context={
                topReign.current
                  ? `current #1 since ${formatDate(topReign.since)} · ${topReign.reigns} ${
                      topReign.reigns === 1 ? "reign" : "reigns"
                    }`
                  : `${topReign.reigns} ${topReign.reigns === 1 ? "reign" : "reigns"}`
              }
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {records.reigns.slice(0, shown("reigns")).map((r, i) => (
                    <Fragment key={r.player}>
                      <tr>
                        <td className="rank-cell">{i + 1}</td>
                        <td>
                          <PlayerLink name={r.player} />{" "}
                          {r.current && <span className="badge gold">current #1</span>}
                        </td>
                        <td className="num" style={{ fontFamily: "var(--mono)" }}>
                          {r.days} {r.days === 1 ? "day" : "days"}
                        </td>
                        <td style={{ color: "var(--text-dim)" }}>
                          {r.reigns} {r.reigns === 1 ? "reign" : "reigns"}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn ghost"
                            style={{ padding: "2px 10px", fontSize: 11 }}
                            onClick={() =>
                              setExpandedReign(expandedReign === r.player ? null : r.player)
                            }
                          >
                            {expandedReign === r.player ? "Hide" : "Details"}
                          </button>
                        </td>
                      </tr>
                      {expandedReign === r.player && (
                        <tr>
                          <td />
                          <td colSpan={4}>
                            <div
                              style={{
                                display: "grid",
                                gap: 4,
                                padding: "2px 0 10px",
                                fontSize: 13,
                                color: "var(--text-dim)",
                              }}
                            >
                              {r.spans.map((s, j) => (
                                <div key={j}>{spanLine(s)}</div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("reigns", records.reigns.length)}
          </>
        ) : (
          <p className="sub">Nobody has been ranked yet.</p>
        )}
      </div>

      <div className="card">
        <h2>Most days in the top 5</h2>
        <p className="sub">Total days spent ranked among the leaderboard's top 5 players.</p>
        {topFive ? (
          <>
            <Hero
              player={topFive.player}
              value={`${topFive.days} days`}
              context={topFive.current ? "currently in the top 5" : "not currently in the top 5"}
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {records.topFive.slice(0, shown("topFive")).map((t, i) => (
                    <Fragment key={t.player}>
                      <tr>
                        <td className="rank-cell">{i + 1}</td>
                        <td>
                          <PlayerLink name={t.player} />{" "}
                          {t.current && <span className="badge neutral">current top 5</span>}
                        </td>
                        <td className="num" style={{ fontFamily: "var(--mono)" }}>
                          {t.days} {t.days === 1 ? "day" : "days"}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn ghost"
                            style={{ padding: "2px 10px", fontSize: 11 }}
                            onClick={() =>
                              setExpandedTopFive(expandedTopFive === t.player ? null : t.player)
                            }
                          >
                            {expandedTopFive === t.player ? "Hide" : "Details"}
                          </button>
                        </td>
                      </tr>
                      {expandedTopFive === t.player && (
                        <tr>
                          <td />
                          <td colSpan={3}>
                            <div
                              style={{
                                display: "grid",
                                gap: 4,
                                padding: "2px 0 10px",
                                fontSize: 13,
                                color: "var(--text-dim)",
                              }}
                            >
                              {t.spans.map((s, j) => (
                                <div key={j}>{spanLine(s)}</div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("topFive", records.topFive.length)}
          </>
        ) : (
          <p className="sub">Nobody has been ranked yet.</p>
        )}
      </div>

      <div className="card">
        <h2>Biggest upset</h2>
        <p className="sub">
          The most improbable win ever recorded — judged by what the win predictor
          would have said just before the match, using only what was known at the
          time. Counts matches where both players were rated.
        </p>
        {topUpset ? (
          <>
            <Hero
              player={topUpset.winner}
              value={`${(topUpset.winProb * 100).toFixed(1)}% chance`}
              context={`beat ${topUpset.loser}${
                topUpset.match.score ? ` ${topUpset.match.score}` : ""
              } · ${formatDate(topUpset.match.date)} · rated ${round0(
                topUpset.winnerRating,
              )} vs ${round0(topUpset.loserRating)}`}
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {records.upsets.slice(0, shown("upsets")).map((u, i) => (
                    <tr key={u.match.id}>
                      <td className="rank-cell">{i + 1}</td>
                      <td>
                        <PlayerLink name={u.winner} />{" "}
                        <span style={{ color: "var(--text-dim)" }}>beat</span>{" "}
                        <PlayerLink name={u.loser} />
                        {u.match.score && (
                          <span style={{ color: "var(--text-dim)" }}> {u.match.score}</span>
                        )}
                      </td>
                      <td className="num" style={{ fontFamily: "var(--mono)" }}>
                        {(u.winProb * 100).toFixed(1)}%
                      </td>
                      <td style={{ color: "var(--text-dim)" }}>{formatDate(u.match.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("upsets", records.upsets.length)}
          </>
        ) : (
          <p className="sub">No upsets between rated players yet.</p>
        )}
      </div>

      <div className="card">
        <h2>Most wins over the #1</h2>
        <p className="sub">
          Career wins against whoever was ranked #1 at the time — beating the best
          while they were the best.
        </p>
        {topKiller ? (
          <>
            {killerLeaders.length > 1 ? (
              <div className="record-hero">
                <div style={{ display: "flex" }}>
                  {killerLeaders.map((g, i) => (
                    <span
                      key={g.player}
                      style={{
                        position: "relative",
                        marginLeft: i ? -16 : 0,
                        zIndex: killerLeaders.length - i,
                      }}
                    >
                      <Avatar player={g.player} size={64} />
                    </span>
                  ))}
                </div>
                <div>
                  <div className="record-value">
                    {topKiller.wins} wins each{" "}
                    <span className="badge neutral" style={{ verticalAlign: "middle" }}>
                      tied
                    </span>
                  </div>
                  <div className="record-context">
                    {killerLeaders.map((g, i) => (
                      <Fragment key={g.player}>
                        {i > 0 && (i === killerLeaders.length - 1 ? " and " : ", ")}
                        <PlayerLink name={g.player} />
                      </Fragment>
                    ))}{" "}
                    share the record
                  </div>
                </div>
              </div>
            ) : (
              <Hero
                player={topKiller.player}
                value={`${topKiller.wins} ${topKiller.wins === 1 ? "win" : "wins"}`}
                context={`${topKiller.victims
                  .map((v) => `${v.count}× vs ${v.name}`)
                  .join(" · ")} · latest ${formatDate(topKiller.latest)}`}
              />
            )}
            <div className="table-wrap">
              <table>
                <tbody>
                  {records.giantKillers.slice(0, shown("killers")).map((g, i) => (
                    <Fragment key={g.player}>
                      <tr>
                        <td className="rank-cell">{i + 1}</td>
                        <td>
                          <PlayerLink name={g.player} />
                        </td>
                        <td className="num" style={{ fontFamily: "var(--mono)" }}>
                          {g.wins} {g.wins === 1 ? "win" : "wins"}
                        </td>
                        <td style={{ color: "var(--text-dim)" }}>
                          latest {formatDate(g.latest)}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn ghost"
                            style={{ padding: "2px 10px", fontSize: 11 }}
                            onClick={() =>
                              setExpandedKiller(expandedKiller === g.player ? null : g.player)
                            }
                          >
                            {expandedKiller === g.player ? "Hide" : "Details"}
                          </button>
                        </td>
                      </tr>
                      {expandedKiller === g.player && (
                        <tr>
                          <td />
                          <td colSpan={4}>
                            <div
                              style={{
                                display: "grid",
                                gap: 4,
                                padding: "2px 0 10px",
                                fontSize: 13,
                                color: "var(--text-dim)",
                              }}
                            >
                              {g.victories.map((v) => (
                                <div key={v.id}>
                                  {formatDate(v.date)} — beat{" "}
                                  <PlayerLink name={v.loserName} />
                                  {v.score ? ` ${v.score}` : ""}
                                  {v.tournament && (
                                    <span
                                      className="badge gold"
                                      style={{ marginLeft: 8, fontSize: 11 }}
                                    >
                                      🏆 {v.tournament}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("killers", records.giantKillers.length)}
          </>
        ) : (
          <p className="sub">Nobody has beaten a reigning #1 yet.</p>
        )}
      </div>

      <div className="card">
        <h2>Highest rating ever</h2>
        <p className="sub">The best rating anyone has ever held while ranked.</p>
        {topHigh ? (
          <>
            <Hero
              player={topHigh.player}
              value={round0(topHigh.rating)}
              context={`reached ${formatDate(topHigh.date)}`}
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {records.highest.slice(0, shown("highest")).map((r, i) => (
                    <tr key={r.player}>
                      <td className="rank-cell">{i + 1}</td>
                      <td>
                        <PlayerLink name={r.player} />
                      </td>
                      <td className="num rating">{round0(r.rating)}</td>
                      <td style={{ color: "var(--text-dim)" }}>{formatDate(r.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("highest", records.highest.length)}
          </>
        ) : (
          <p className="sub">Nobody has been ranked yet — players need {RATED_MIN} matches.</p>
        )}
      </div>

      <div className="card">
        <h2>Lowest rating ever</h2>
        <p className="sub">The lowest rating anyone has ever held while ranked.</p>
        {topLow ? (
          <>
            <Hero
              player={topLow.player}
              value={round0(topLow.rating)}
              context={`hit ${formatDate(topLow.date)}`}
            />
            <div className="table-wrap">
              <table>
                <tbody>
                  {records.lowest.slice(0, shown("lowest")).map((r, i) => (
                    <tr key={r.player}>
                      <td className="rank-cell">{i + 1}</td>
                      <td>
                        <PlayerLink name={r.player} />
                      </td>
                      <td className="num rating">{round0(r.rating)}</td>
                      <td style={{ color: "var(--text-dim)" }}>{formatDate(r.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {seeMore("lowest", records.lowest.length)}
          </>
        ) : (
          <p className="sub">Nobody has been ranked yet — players need {RATED_MIN} matches.</p>
        )}
      </div>

      {longestSetCard("Longest set — first to 11", "11", longSets11, "15-13")}
      {longestSetCard("Longest set — first to 21", "21", longSets21, "33-31")}
    </div>
  );
}
