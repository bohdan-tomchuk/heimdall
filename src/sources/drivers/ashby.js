// Ashby company boards. One request per board: the public posting API returns every listed posting with its full text.
// list(slug) -> [{ id, url, posting }]; parse(posting, { company }) -> Vacancy. Dates are exact (publishedAt).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'ashby';
export const boardUrl = (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const body = JSON.parse(r.html);
  if (!Array.isArray(body?.jobs)) throw new Error('unexpected job-board shape');
  return body.jobs.filter((p) => p.isListed !== false).map((posting) => ({ id: String(posting.id), url: posting.jobUrl, posting }));
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const description = plain(posting.descriptionHtml) || (posting.descriptionPlain ?? '').trim();
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const places = [posting.location, ...(posting.secondaryLocations ?? []).map((s) => s.location)].filter(Boolean);
  const location = places.length ? [...new Set(places)].join('; ') : null;
  const remote = posting.isRemote === true || posting.workplaceType === 'Remote';
  const date = posting.publishedAt?.slice(0, 10) ?? null;
  return {
    id: String(posting.id), url: posting.jobUrl, title: posting.title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.applyUrl ?? posting.jobUrl,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
