// One-off migration: add the target column to set_records so first-to-11
// and first-to-21 sets are stored explicitly (points alone can't tell a
// deuce marathon first-to-11 like 23-21 apart from a first-to-21 set).
// Existing rows are backfilled by score: winner on 21+ points → 21.
// Usage: node scripts/migrate-set-target.mjs <supabase-access-token>
//   (or set SUPABASE_ACCESS_TOKEN in the environment)

const PROJECT_REF = "relzupxewubsuueesvoy";
const token = process.argv[2] || process.env.SUPABASE_ACCESS_TOKEN;
if (!token) {
  console.error("Provide a Supabase access token (argv or SUPABASE_ACCESS_TOKEN).");
  process.exit(1);
}

const SQL = `
alter table public.set_records add column if not exists target int;

update public.set_records
  set target = case when (split_part(score, '-', 1))::int >= 21 then 21 else 11 end
  where target is null;

-- Known correction: Emily's 26-24 over Patrick was a deuce first-to-11 set.
update public.set_records
  set target = 11
  where winner = 'Emily' and loser = 'Patrick' and score = '26-24';

alter table public.set_records alter column target set not null;
alter table public.set_records alter column target set default 21;

select id, date, winner, loser, score, target from public.set_records order by date;
`;

const res = await fetch(
  `https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`,
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query: SQL }),
  },
);
const text = await res.text();
if (!res.ok) {
  console.error(`HTTP ${res.status}: ${text}`);
  process.exit(1);
}
console.log("Migration applied. set_records rows:", text);
