// Lever company boards. One request per board: the postings API returns every open posting with its full text.
// list(slug) -> [{ id, url, posting }]; parse(posting, { company }) -> Vacancy. Dates are exact (createdAt, epoch ms).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'lever';
export const HOSTS = ['https://api.lever.co', 'https://api.eu.lever.co']; // a board lives on exactly one of them
export const boardUrl = (slug, host = HOSTS[0]) => `${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('[');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
// The US host answers 404 for an EU board, so the EU host is tried next.
export async function list(slug, { get }) {
  let r;
  for (const host of HOSTS) {
    r = await get(slug, boardUrl(slug, host));
    if (r.status === 200) return JSON.parse(r.html).map((posting) => ({ id: String(posting.id), url: posting.hostedUrl, posting }));
    if (r.status !== 404) break;
  }
  throw new Error(`HTTP ${r.status}`);
}

// `lists` are the titled sections (requirements, responsibilities...) with an HTML body.
const section = (list) => `${list.text.trim()}\n${blockText(cheerio.load(`<div>${list.content ?? ''}</div>`).root())}`;
const tidy = (text) => text.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');

export function parse(posting, { company }) {
  const parts = [posting.descriptionPlain, ...(posting.lists ?? []).map(section), posting.additionalPlain];
  const description = tidy(parts.map((s) => (s ?? '').trim()).filter(Boolean).join('\n\n'));
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const location = posting.categories?.allLocations?.join('; ') || posting.categories?.location || null;
  const remote = posting.workplaceType === 'remote' || (location != null && /remote|віддален/i.test(location));
  const date = posting.createdAt ? new Date(posting.createdAt).toISOString().slice(0, 10) : null;
  const salary_raw = posting.salaryRange ? JSON.stringify(posting.salaryRange) : null;
  return {
    id: String(posting.id), url: posting.hostedUrl, title: posting.text, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.applyUrl ?? posting.hostedUrl,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
