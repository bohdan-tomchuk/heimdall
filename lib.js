// Parse helpers shared by drivers. No dependencies, so drivers stay runnable on the server without npm install.

// ponytail: fixed FX rates; salaries are ~all in $ anyway. Edit if € / ₴ ones matter.
const TO_USD = { $: 1, '€': 1.15, '₴': 1 / 41.5 };

const day = (d) => Date.parse(d) / 864e5;
// anchors: [{ id, date }] sorted by id. Linear interpolation, extrapolates from the edge segment.
export function estimateDate(id, anchors) {
  if (anchors.length < 2) return null;
  let i = anchors.findIndex((a) => a.id >= id);
  if (i === -1) i = anchors.length - 1; else if (i === 0) i = 1;
  const a = anchors[i - 1], b = anchors[i];
  const d = day(a.date) + ((id - a.id) * (day(b.date) - day(a.date))) / (b.id - a.id);
  return new Date(d * 864e5).toISOString().slice(0, 10);
}

// Year must not be the view counter that follows on Djinni: "Опубліковано 1 вересня 1001 перегляд".
export const UA_DATE = /(\d{1,2}) ([а-яєії]+)(?: (\d{4})(?! перегляд))?/;
const MONTHS = { січня: 1, лютого: 2, березня: 3, квітня: 4, травня: 5, червня: 6, липня: 7, серпня: 8, вересня: 9, жовтня: 10, листопада: 11, грудня: 12 };
// m = match of UA_DATE ("17 грудня" / "17 грудня 2025"); year-less dates resolved against fetchedAt.
export function uaDate(m, fetchedAt) {
  if (!m) return null;
  const [, d, mon, y] = m;
  if (!MONTHS[mon]) return null;
  let year = y ? +y : new Date(fetchedAt).getUTCFullYear();
  const iso = (yy) => `${yy}-${String(MONTHS[mon]).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!y && iso(year) > fetchedAt.slice(0, 10)) year--; // "17 грудня" seen in January = last year
  return iso(year);
}

export function parseSalary(s) {
  if (!s) return { min: null, max: null, cur: null };
  const cur = s.match(/[$€₴]/)?.[0] ?? (/грн/i.test(s) ? '₴' : '$');
  const nums = [...s.replace(/(\d)[\s  ](?=\d{3}\b)/g, '$1').matchAll(/\d+/g)].map(Number);
  const t = s.trim().toLowerCase();
  if (!nums.length) return { min: null, max: null, cur: null };
  if (t.startsWith('до')) return { min: null, max: nums[0], cur };
  if (t.startsWith('від')) return { min: nums[0], max: null, cur };
  return { min: nums[0], max: nums[1] ?? nums[0], cur };
}
export const usd = (v, cur) => (v == null ? null : Math.round(v * TO_USD[cur]));

// cheerio element -> plain text with "- " bullets and line breaks kept.
export function blockText(el) {
  const d = el.first().clone();
  d.find('br').replaceWith('\n');
  d.find('li').prepend('- ');
  d.find('p, li, h1, h2, h3, h4, div, ul, ol').append('\n');
  return d.text().replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
