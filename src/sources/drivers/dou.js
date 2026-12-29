// DOU driver. Vacancy pages live at /companies/<slug>/vacancies/<id>/ and 404 without the right slug, so IDs can't be
// walked. Discovery (once, resumable): Wayback CDX (vacancies captured since 2024) + sitemap-vacancies.xml (active
// ones) -> table `urls`. Fetch: live page (closed vacancies stay online); on live 404 -> the Wayback snapshot.
// Parse: no skills / experience fields on DOU, so both come from the requirements block of the description;
// the page date is the last *update*, so `date` is estimated from the ID (lower envelope of page dates).
import { gunzipSync } from 'node:zlib';
import { estimateDate, uaDate, UA_DATE, parseSalary, usd, blockText } from '../parse-helpers.js';

const MIN_ID = +(process.env.DOU_MIN_ID ?? 248000); // ~250000 = Jan 2024; a bit earlier for the date envelope edge
const CDX_FROM = process.env.DOU_CDX_FROM ?? '2024';
const CDX_PAGE = 3000;
const VAC = /^https?:\/\/jobs\.dou\.ua\/companies\/([^/?#]+)\/vacancies\/(\d+)\//;
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' };

// ---------- discovery ----------
// One-off requests outside the paced fetch loop: retry forever with backoff (CDX often 504s / goes offline).
async function getText(url, { log, sleep }) {
  for (let wait = 30e3; ; wait = Math.min(wait * 2, 10 * 60e3)) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(5 * 60e3) });
      if (res.ok) return await res.text();
      log(`discovery: HTTP ${res.status} for ${url.slice(0, 120)}, retry in ${wait / 1e3}s`);
    } catch (e) {
      log(`discovery: ${e.cause?.code ?? e.name} for ${url.slice(0, 120)}, retry in ${wait / 1e3}s`);
    }
    await sleep(wait);
  }
}

async function discover(db, ctx) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS urls (
      id INTEGER PRIMARY KEY,
      url TEXT NOT NULL,      -- live URL
      wb_ts TEXT,             -- Wayback 200 capture timestamp, for the 404 fallback
      wb_url TEXT,            -- URL exactly as captured
      src TEXT NOT NULL       -- wayback | sitemap
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`);
  const getMeta = (k) => db.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value;
  const setMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  const upsertWb = db.prepare(`INSERT INTO urls (id, url, wb_ts, wb_url, src) VALUES (?, ?, ?, ?, 'wayback')
    ON CONFLICT(id) DO UPDATE SET wb_ts = coalesce(wb_ts, excluded.wb_ts),
      wb_url = CASE WHEN wb_ts IS NULL THEN excluded.wb_url ELSE wb_url END`);
  const upsertSm = db.prepare(`INSERT INTO urls (id, url, src) VALUES (?, ?, 'sitemap') ON CONFLICT(id) DO UPDATE SET url = excluded.url`);

  // Regex filters on CDX make it scan for minutes; collapse + client-side filtering is ~2s per page.
  while (getMeta('cdx_done') !== '1') {
    const resume = getMeta('cdx_resume');
    const q = new URLSearchParams({ url: 'jobs.dou.ua/companies/', matchType: 'prefix', from: CDX_FROM, fl: 'original,timestamp,statuscode',
      collapse: 'urlkey', limit: CDX_PAGE, showResumeKey: 'true', ...(resume && { resumeKey: resume }) });
    const lines = (await getText(`https://web.archive.org/cdx/search/cdx?${q}`, ctx)).trim().split('\n');
    // Last page has no resume key; otherwise the response ends with "", "<resumeKey>".
    const nextKey = lines.length >= 2 && lines.at(-2) === '' ? lines.at(-1) : null;
    let n = 0;
    db.exec('BEGIN');
    for (const l of nextKey ? lines.slice(0, -2) : lines) {
      const [original, ts, status] = l.split(' ');
      const m = original?.match(VAC);
      if (!m || +m[2] < MIN_ID) continue;
      upsertWb.run(+m[2], `https://jobs.dou.ua/companies/${m[1]}/vacancies/${m[2]}/`, status === '200' ? ts : null, status === '200' ? original : null);
      n++;
    }
    if (nextKey) setMeta.run('cdx_resume', nextKey); else setMeta.run('cdx_done', '1');
    db.exec('COMMIT');
    ctx.log(`discovery: CDX page +${n} vacancy captures, ${db.prepare('SELECT count(*) c FROM urls').get().c} IDs total${nextKey ? '' : ', CDX done'}`);
    await ctx.sleep(1000);
  }

  if (getMeta('sitemap_done') !== '1') {
    const xml = await getText('https://jobs.dou.ua/sitemap-vacancies.xml', ctx);
    let n = 0;
    db.exec('BEGIN');
    for (const [, u] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const m = u.match(VAC);
      if (m && +m[2] >= MIN_ID) { upsertSm.run(+m[2], `https://jobs.dou.ua/companies/${m[1]}/vacancies/${m[2]}/`); n++; }
    }
    setMeta.run('sitemap_done', '1');
    db.exec('COMMIT');
    ctx.log(`discovery: sitemap ${n} active vacancies, ${db.prepare('SELECT count(*) c FROM urls').get().c} IDs total`);
  }
}

// ---------- fetch ----------
let queue = [], pos = 0;

export async function init(db, ctx) {
  await discover(db, ctx);
  queue = db.prepare('SELECT id, url, wb_ts, wb_url FROM urls ORDER BY id').all().filter((r) => !ctx.done.has(r.id));
  return `${queue.length} DOU vacancies to fetch (ids >= ${MIN_ID})`;
}

export async function next() {
  const r = queue[pos++];
  if (!r) return null;
  return { id: r.id, urls: [r.url, ...(r.wb_ts ? [`https://web.archive.org/web/${r.wb_ts}id_/${r.wb_url}`] : [])] };
}

export const onSaved = () => {};
export const isJob = (id, html) => html.includes('class="l-vacancy') && html.includes(`/vacancies/${id}/`);
// Live mode: the general feed of newest vacancies -> [{ id, url }].
export const feedUrl = 'https://jobs.dou.ua/vacancies/feeds/';
export const parseFeed = (xml) => [...xml.matchAll(/<link>\s*(?:<!\[CDATA\[)?\s*(https:\/\/jobs\.dou\.ua\/companies\/[^/<\]]+\/vacancies\/(\d+)\/)[^<\]]*/g)].map((m) => ({ id: +m[2], url: m[1] }));
// Gap catch-up: active vacancies from sitemap-vacancies.xml newer than the newest known id.
export const sitemapUrl = 'https://jobs.dou.ua/sitemap-vacancies.xml';
export const parseSitemap = (xml, lastId) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)]
  .map(([, u]) => u.match(VAC)).filter((m) => m && +m[2] > lastId)
  .map((m) => ({ id: +m[2], url: `https://jobs.dou.ua/companies/${m[1]}/vacancies/${m[2]}/` }));
// Apply form: redirect to the company site / ATS (dou.ua/goto/vacancy), DOU's own form (#apply link) or none (closed).
export function applyForm($) {
  const ext = $('a[href*="dou.ua/goto/vacancy"]').first().attr('href');
  if (ext) return { form: 'external', url: ext };
  if ($('a[href="#apply"]').length) return { form: 'dou_internal', url: null };
  return { form: null, url: null };
}
export const isBanned = () => false; // ban page unknown; 403/429 go through the generic backoff
// A 200 snapshot that isn't a vacancy page won't change on retry: don't pause the whole run over it.
export const isPermanentMiss = (url) => url.startsWith('https://web.archive.org/');
export const position = () => `${pos}/${queue.length}`;
export const left = () => Math.max(0, queue.length - pos);
export const doneMsg = () => `all ${queue.length} discovered URLs processed`;

// ---------- parse ----------
const DATE_RE = new RegExp(`class="date">\\s*${UA_DATE.source}`);
let anchors = [];

// Page date >= creation date, and most vacancies are never bumped, so the per-bucket minimum of page dates,
// made monotonic from the right, tracks creation date by ID.
export function prepare(rows = []) {
  const BUCKET = 500, min = new Map();
  for (const r of rows) {
    const d = uaDate(gunzipSync(r.html).toString('utf8').match(DATE_RE), r.fetched_at);
    if (!d) continue;
    const b = Math.floor(r.id / BUCKET), cur = min.get(b);
    if (!cur || d < cur.date) min.set(b, { id: r.id, date: d });
  }
  anchors = [...min.values()].sort((a, b) => a.id - b.id);
  for (let i = anchors.length - 2; i >= 0; i--) if (anchors[i].date > anchors[i + 1].date) anchors[i].date = anchors[i + 1].date;
  // Drop flat runs' interior points so interpolation isn't stair-stepped; keep the first point of each run.
  anchors = anchors.filter((a, i) => i === 0 || a.date !== anchors[i - 1].date || i === anchors.length - 1);
  return `${anchors.length} date anchors from page dates`;
}

const BULLET = /^[-—–•·*▪►➤✓✔✅🔹🔸]\s*/u;
const REQ_H = /requirement|qualification|must[\s-]?have|looking for|we expect|you (?:have|bring|need|should)|your (?:skills|profile|experience|background)|about you|who you are|ideal candidate|from you|ідеальн|skills|what you need|вимог|очікуємо|що для нас важливо|навички|що потрібно|ти маєш|потрібн[оі] від тебе|требован|ожида/i;
const NICE_H = /nice[\s-]?to[\s-]?have|(?:a|be a|will be a) plus|bonus|preferred|advantage|буде плюсом|буде перевагою|бонусом|плюсом|будет плюсом|преимуществ/i;
// Anchored to the heading start: words like "team" / "project" also appear inside unbulleted requirement lines.
const OTHER_H = /^\W*(?:responsib|what you|what else|you will|your (?:role|tasks|day|responsib)|what we offer|we offer|offer|benefit|perks|about|why|how |our |the (?:role|team|project|company)|team\b|project\b|hiring|interview|candidate journey|job details|description|location|обов|задач|твої задачі|що (?:ми )?пропонуємо|пропонуємо|що ти (?:знайдеш|отримаєш)|що (?:буде )?робити|про |умови|етапи|наш|обязан|мы предлагаем|предлагаем|о нас|условия)/i;
const isHeading = (l) => l.length <= 80 && !BULLET.test(l) && (l.endsWith(':') || (!/[.;!?]$/.test(l) && l.split(/\s+/).length <= 8));

// Lines of the requirements section(s), from a REQ heading up to a NICE / other known section heading.
// Unknown headings inside ("Core Technical Skills") don't end the section.
export function requirements(description) {
  const out = [];
  let inReq = false, found = false;
  for (const l of description.split('\n').map((s) => s.trim()).filter(Boolean)) {
    if (isHeading(l)) {
      if (NICE_H.test(l)) { inReq = false; continue; }
      if (REQ_H.test(l)) { inReq = found = true; continue; }
      if (OTHER_H.test(l)) { inReq = false; continue; }
    }
    if (inReq) out.push(l.replace(BULLET, ''));
  }
  return found ? out : null;
}

// Overall years: "5+ years ... 2+ years with React" -> 5. Ranges "2-3 роки" -> 2.
const YEARS = /(\d{1,2})\s*\+?\s*(?:[-–—]\s*\d{1,2}\s*)?(?:years?|yrs|рок(?:ів|и|у)?|лет|года?)/gi;
export function experienceYears(text) {
  const ys = [...(text ?? '').matchAll(YEARS)].map((m) => +m[1]).filter((y) => y <= 15);
  return ys.length ? { years: Math.max(...ys), raw: [...text.matchAll(YEARS)].map((m) => m[0]).join('; ') } : null;
}

export function parseJob({ id, url, html, fetchedAt, $ }) {
  const clean = (s) => s.replace(/\s+/g, ' ').trim();
  const txt = (el) => clean($(el).text());
  const title = txt($('h1').first()).replace(/\s*\(вакансія неактивна\)$/, '');
  const location = txt($('.sh-info .place').first()) || null;
  const salary_raw = txt($('.sh-info .salary').first()) || null;
  const salary = parseSalary(salary_raw);
  const description = blockText($('.b-typo.vacancy-section'));
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const date_estimated = estimateDate(id, anchors);
  const form = applyForm($);
  return {
    id, url, title,
    company: txt($('.b-compinfo .l-n a').first()) || null,
    company_slug: url.match(/\/companies\/([^/?#]+)\/vacancies\//)?.[1] ?? null,
    category: txt($('.breadcrumbs a[href*="category="]').first()) || null, category_parent: null,
    is_active: $('.l-vacancy').hasClass('__inactive') ? 0 : 1, // for snapshots: as of capture time
    from_archive: url.startsWith('https://web.archive.org/') ? 1 : 0,
    date: date_estimated, date_published: null, date_updated: uaDate(html.match(DATE_RE), fetchedAt), date_estimated,
    salary_raw, salary_min: salary.min, salary_max: salary.max, salary_currency: salary.cur,
    salary_usd_min: usd(salary.min, salary.cur), salary_usd_max: usd(salary.max, salary.cur),
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    // Same buckets analyze.py uses for Djinni: "віддалено" alone = remote only.
    work_format: !location ? null : location === 'віддалено' ? 'Тільки віддалено' : /віддалено/.test(location) ? 'Офіс або віддалено' : 'Офіс',
    location,
    apply_form: form.form, apply_url: form.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
