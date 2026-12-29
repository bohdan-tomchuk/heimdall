// Remotive, a job site (not a company board). The slug is a category; the API returns every open listing with the full HTML text.
// list(slug) -> [{ id, url, posting }]; parse(posting) -> Vacancy. The Publisher is the posting's company_name. The Card links to the Remotive URL, as their terms require.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'remotive';
export const boardUrl = (slug) => `https://remotive.com/api/remote-jobs?category=${encodeURIComponent(slug)}`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html).jobs.map((posting) => ({ id: String(posting.id), url: posting.url, posting }));
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

const locationOf = (required) => `Remote (${required?.trim() || 'Worldwide'})`;

export function parse(posting) {
  const description = plain(posting.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const date = posting.publication_date ? new Date(`${posting.publication_date}Z`).toISOString().slice(0, 10) : null;
  return {
    id: String(posting.id), url: posting.url, title: posting.title, company: posting.company_name ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: posting.salary || null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: 'Тільки віддалено',
    location: locationOf(posting.candidate_required_location),
    apply_form: 'external', apply_url: posting.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
