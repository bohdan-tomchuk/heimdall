// Workable company boards. One request per account: the public widget API with details=true returns every open job with its full text.
// list(slug) -> [{ id, url, posting }]; parse(posting, { company }) -> Vacancy. Dates are exact (published_on).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'workable';
export const boardUrl = (slug) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}?details=true`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const body = JSON.parse(r.html);
  if (!Array.isArray(body?.jobs)) throw new Error('unexpected widget shape');
  // The widget repeats a job once per location (same shortcode, one city each): merge them into one posting with every location,
  // or the last copy would win and a "Ukraine, remote" job could be stored as Brazil only.
  const byCode = new Map();
  for (const job of body.jobs) {
    const code = String(job.shortcode);
    const seen = byCode.get(code);
    const locations = job.locations?.length ? job.locations : [{ city: job.city, country: job.country }];
    if (seen) seen.locations.push(...locations);
    else byCode.set(code, { ...job, locations: [...locations] });
  }
  return [...byCode.entries()].map(([id, posting]) => ({ id, url: posting.url, posting }));
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());
const place = (l) => [l.city, l.country].filter(Boolean).join(', ');

export function parse(posting, { company }) {
  const description = plain(posting.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const listed = (posting.locations ?? []).filter((l) => !l.hidden).map(place).filter(Boolean);
  const places = listed.length ? listed : [place(posting)].filter(Boolean);
  const location = places.length ? [...new Set(places)].join('; ') : null;
  const date = (posting.published_on ?? posting.created_at)?.slice(0, 10) ?? null;
  return {
    id: String(posting.shortcode), url: posting.url, title: posting.title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: posting.telecommuting ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.application_url ?? posting.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
