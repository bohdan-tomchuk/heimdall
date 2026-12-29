// Recruitee company boards. One request per board: the company subdomain's offers API returns every open offer with its full text.
// list(slug) -> [{ id, url, posting }]; parse(posting, { company }) -> Vacancy. Dates are exact (published_at).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'recruitee';
export const boardUrl = (slug) => `https://${encodeURIComponent(slug)}.recruitee.com/api/offers/`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html).offers.map((posting) => ({ id: String(posting.id), url: posting.careers_url, posting }));
}

// blockText already collapses whitespace and trims, so joining the parts needs no further cleanup.
const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const description = [posting.description, posting.requirements].map(plain).filter(Boolean).join('\n\n');
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  // Without a `locations` list, fall back to the offer's own city/country.
  const places = posting.locations?.length ? posting.locations : [posting];
  const location = places.map((l) => [l.city, l.country].filter(Boolean).join(', ')).filter(Boolean).join('; ') || null;
  const remote = posting.remote && !posting.hybrid && !posting.on_site;
  const date = (posting.published_at ?? posting.created_at)?.slice(0, 10) ?? null;
  const { salary } = posting;
  const salary_raw = salary && (salary.min != null || salary.max != null) ? JSON.stringify(salary) : null;
  return {
    id: String(posting.id), url: posting.careers_url, title: posting.title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: posting.updated_at?.slice(0, 10) ?? null, date_estimated: null,
    salary_raw, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.careers_apply_url ?? posting.careers_url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
