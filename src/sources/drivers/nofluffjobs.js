// No Fluff Jobs, a job site (not a company board). The slug is a category (backend, frontend, fullstack). The search API takes the category
// and `city=remote` in the body, so only remote listings are fetched, a page at a time; the listing carries no text, so a second request
// per posting (detail) is made by the pass only for Vacancies it does not know yet. A stored posting is the trimmed list entry plus `detail`.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> detail JSON; parse(posting) -> Vacancy. The Publisher is the posting's company name.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'nofluffjobs';
const API = 'https://nofluffjobs.com/api';
export const boardUrl = (page = 1) => `${API}/search/posting?page=${page}&salaryCurrency=PLN&salaryPeriod=month&region=pl`;
export const detailUrl = (url) => `${API}/posting/${encodeURIComponent(url)}`;
export const postingUrl = (url) => `https://nofluffjobs.com/job/${encodeURIComponent(url)}`;
export const isBanned = () => false;
// The API answers 406 to the shared HTML Accept header.
const JSON_HEADERS = { Accept: 'application/json', 'content-type': 'application/json' };
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// The raw entry is ~5 KB of logos and per-province places; keep what parse needs, and nothing that changes on a bump (`renewed`).
const trim = (p) => ({
  id: p.id, url: p.url, name: p.name, title: p.title, category: p.category, technology: p.technology, seniority: p.seniority, posted: p.posted,
  salary: p.salary, fullyRemote: !!p.location?.fullyRemote,
  countries: [...new Set((p.location?.places ?? []).map((q) => q.country).filter((c) => /^[A-Z]{3}$/.test(c?.code)).map((c) => c.name))],
  cities: [...new Set((p.location?.places ?? []).filter((q) => !q.provinceOnly && q.city && !/^remote$/i.test(q.city)).map((q) => q.city))],
});

// get(id, url, init) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
export async function list(slug, { get }) {
  const items = new Map();
  for (let page = 1, pages = 1; page <= pages; page++) {
    const r = await get(slug, boardUrl(page), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ rawSearch: `category=${slug} city=remote` }) });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const data = JSON.parse(r.html);
    pages = data.totalPages ?? 1;
    for (const p of data.postings) {
      if (p.category !== slug || !p.location?.fullyRemote || items.has(p.id)) continue;
      items.set(p.id, { id: p.id, url: postingUrl(p.url), posting: trim(p) });
    }
  }
  return [...items.values()];
}

export async function detail(slug, { posting }, { get }) {
  const r = await get(posting.id, detailUrl(posting.url), { headers: { Accept: 'application/json' } });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html);
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

// Remote here almost always means Poland: the countries of the places are the restriction accessibleFromUkraine reads.
const locationOf = (p) => {
  const countries = p.countries.join(', ');
  if (p.fullyRemote) return `Remote (${countries || 'Worldwide'})`;
  return [p.cities.join(', '), countries].filter(Boolean).join(', ') || null;
};

const SALARY_TYPES = { b2b: 'B2B', permanent: 'UoP', zlecenie: 'zlecenie', internship: 'internship' };
const salaryOf = (s) => {
  if (!s?.from) return null;
  const range = s.to && s.to !== s.from ? `${s.from}–${s.to}` : `${s.from}`;
  return `${range} ${s.currency} ${SALARY_TYPES[s.type] ?? s.type ?? ''}/${String(s.period ?? 'Month').toLowerCase()}`.replace(/ +\//, '/');
};

export function parse(posting) {
  const d = posting.detail ?? {};
  const section = (title, html) => (html ? `${title}\n${plain(html)}` : null);
  const tasks = d.specs?.dailyTasks?.length ? `Daily tasks\n${d.specs.dailyTasks.map((t) => `- ${t}`).join('\n')}` : null;
  const description = [section('Description', d.details?.description), tasks, section('Requirements', d.requirements?.description)].filter(Boolean).join('\n\n');
  const musts = (d.requirements?.musts ?? []).map((m) => m.value);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const date = posting.posted ? new Date(posting.posted).toISOString().slice(0, 10) : null;
  const url = postingUrl(posting.url);
  return {
    id: posting.id, url, title: posting.title, company: posting.name ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: salaryOf(posting.salary), salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: posting.fullyRemote ? 'Тільки віддалено' : null,
    location: locationOf(posting),
    apply_form: 'external', apply_url: url,
    skills: req ?? musts, requirements_found: req ? 1 : 0, description,
  };
}
