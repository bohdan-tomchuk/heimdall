// Greenhouse company boards. One request per board: boards-api returns every open posting with its full content.
// list(slug) -> [{ id, url, posting }]; parse(posting, { company }) -> Vacancy. Dates are exact (first_published).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'greenhouse';
export const boardUrl = (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html).jobs.map((posting) => ({ id: String(posting.id), url: posting.absolute_url, posting }));
}

// `content` is HTML escaped once more: decode the entities, then flatten the markup.
const plain = (content) => blockText(cheerio.load(cheerio.load(`<div>${content ?? ''}</div>`).text()).root());

export function parse(posting, { company }) {
  const description = plain(posting.content);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const location = posting.location?.name ?? null;
  const salary_raw = posting.pay_input_ranges?.length ? JSON.stringify(posting.pay_input_ranges) : null;
  const date = (posting.first_published ?? posting.updated_at)?.slice(0, 10) ?? null;
  return {
    id: String(posting.id), url: posting.absolute_url, title: posting.title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: posting.updated_at?.slice(0, 10) ?? null, date_estimated: null,
    salary_raw, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: location && /remote|віддален/i.test(location) ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.absolute_url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
