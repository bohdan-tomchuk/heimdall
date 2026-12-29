// One-off: builds anchors.json (job ID -> date) so parse.js can date closed jobs,
// whose pages carry no date. Source: Wayback Machine snapshots of Djinni listing pages.
// A snapshot taken at time T shows jobs up to ID X, so "ID X existed by T".
// Running max over time = upper envelope of the ID(date) curve.
import { writeFileSync } from 'node:fs';

const FROM = process.env.FROM ?? '202312';
const PER_WEEK = +(process.env.PER_WEEK ?? 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const maxJobId = (html) => Math.max(0, ...[...html.matchAll(/\/jobs\/(\d{6,7})-/g)].map((m) => +m[1]));

async function get(url) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if (res.ok) return await res.text();
      if (res.status === 404) return '';
      throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (i >= 4) { console.error(`give up ${url}: ${e.message}`); return ''; }
      await sleep(15_000 * 2 ** i);
    }
  }
}

function months() {
  const out = [];
  const d = new Date(Date.UTC(+FROM.slice(0, 4), +FROM.slice(4) - 1, 1));
  while (d <= new Date()) {
    out.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

const tsToDate = (ts) => `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`;
const points = [];

for (const m of months()) {
  const q = new URLSearchParams({
    url: 'djinni.co/jobs/', matchType: 'prefix', from: m, to: m,
    fl: 'timestamp,original', collapse: 'timestamp:8',
  });
  q.append('filter', 'statuscode:200');
  q.append('filter', 'original:.*djinni\\.co(:80)?/jobs/(\\?.*)?$');
  const rows = (await get(`https://web.archive.org/cdx/search/cdx?${q}`))
    .split('\n').filter(Boolean).map((l) => l.split(' '));

  // Up to PER_WEEK snapshots per week, spread out.
  const byWeek = Map.groupBy(rows, ([ts]) => Math.floor(Date.parse(tsToDate(ts)) / 6048e5));
  const picked = [...byWeek.values()].flatMap((w) =>
    w.length <= PER_WEEK ? w : Array.from({ length: PER_WEEK }, (_, i) => w[Math.round((i * (w.length - 1)) / (PER_WEEK - 1))]));

  for (const [ts, original] of picked) {
    const id = maxJobId(await get(`https://web.archive.org/web/${ts}id_/${original}`));
    if (id) points.push({ date: tsToDate(ts), id });
    await sleep(1500);
  }
  console.log(`${m}: ${rows.length} days archived, ${picked.length} fetched, max id ${Math.max(0, ...points.map((p) => p.id))}`);
}

const live = maxJobId(await get('https://djinni.co/jobs/'));
if (live) points.push({ date: new Date().toISOString().slice(0, 10), id: live });

// Upper envelope: IDs only grow, so keep a point only when it raises the running max.
points.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
const anchors = [];
for (const p of points) {
  if (p.id <= (anchors.at(-1)?.id ?? 0)) continue;
  if (anchors.at(-1)?.date === p.date) anchors.pop();
  anchors.push(p);
}
writeFileSync('src/sources/anchors.json', JSON.stringify(anchors, null, 1));
console.log(`src/sources/anchors.json: ${anchors.length} points, ${anchors[0]?.date} → ${anchors.at(-1)?.date}`);
