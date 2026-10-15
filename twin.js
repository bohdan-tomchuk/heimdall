// Twin rule: the same Vacancy on another Source, by text similarity (company name is ignored). Mirrors analyze.py section D;
// test/twin.test.js fails if the thresholds below drift from the ones in analyze.py.
export const XWIN = 90, XJAC = 0.7, XJAC_TITLE = 0.4, XTITLE = 0.9;
const DAY = 86_400_000;

const words = (text) => new Set((text ?? '').toLowerCase().match(/[a-zа-яіїєґ0-9.+#]{3,}/g) ?? []);

function jaccard(a, b) {
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

// Ratcliff/Obershelp ratio, the same measure as Python's difflib.SequenceMatcher(None, a, b).ratio() for short strings.
function matched(a, b) {
  if (!a.length || !b.length) return 0;
  let best = { i: 0, j: 0, n: 0 };
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      cur[j] = prev[j - 1] + 1;
      if (cur[j] > best.n) best = { i: i - cur[j], j: j - cur[j], n: cur[j] };
    }
    prev = cur;
  }
  if (!best.n) return 0;
  return best.n + matched(a.slice(0, best.i), b.slice(0, best.j)) + matched(a.slice(best.i + best.n), b.slice(best.j + best.n));
}
export const titleRatio = (a, b) => (a.length + b.length ? (2 * matched(a, b)) / (a.length + b.length) : 1);

// candidates: vacancies (any source) with title, description, date. Returns the best other-source Twin or null.
export function findTwin(v, candidates) {
  const vw = words(v.description);
  const at = Date.parse(v.date);
  let best = null;
  for (const c of candidates) {
    if (c.source === v.source) continue;
    if (!Number.isNaN(at) && Math.abs(at - Date.parse(c.date)) > XWIN * DAY) continue;
    const s = jaccard(vw, words(c.description));
    if (s >= XJAC_TITLE && (!best || s > best.s)) best = { s, c };
  }
  if (!best) return null;
  const same = titleRatio((v.title ?? '').toLowerCase(), (best.c.title ?? '').toLowerCase());
  return best.s >= XJAC || same >= XTITLE ? best.c : null;
}
