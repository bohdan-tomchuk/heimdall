// BambooHR company boards. careers/list carries no text, so a second request per opening (detail) is made by the pass
// only for Vacancies it does not know yet. A stored posting is the list entry plus `detail` (the jobOpening object).
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> jobOpening; parse(posting, { company }) -> Vacancy.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'bamboohr';
const host = (slug) => `https://${encodeURIComponent(slug)}.bamboohr.com`;
export const boardUrl = (slug) => `${host(slug)}/careers/list`;
export const detailUrl = (slug, id) => `${host(slug)}/careers/${encodeURIComponent(id)}/detail`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const body = JSON.parse(r.html);
  if (!Array.isArray(body?.result)) throw new Error('unexpected careers/list shape');
  return body.result.map((posting) => ({ id: String(posting.id), url: `${host(slug)}/careers/${posting.id}`, posting }));
}

export async function detail(slug, { id }, { get }) {
  const r = await get(id, detailUrl(slug, id));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const opening = JSON.parse(r.html)?.result?.jobOpening;
  if (!opening) throw new Error('unexpected careers detail shape');
  return opening;
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

// locationType: "0" on-site, "1" remote, "2" hybrid.
export function parse(posting, { company }) {
  const full = posting.detail ?? posting;
  const description = plain(full.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const at = full.atsLocation ?? posting.atsLocation ?? {};
  const loc = full.location ?? posting.location ?? {};
  const place = [at.city || loc.city, at.country || loc.addressCountry || loc.country].filter(Boolean).join(', ');
  const location = place || null;
  const remote = posting.isRemote === true || full.isRemote === true || String(full.locationType ?? posting.locationType) === '1';
  const date = full.datePosted?.slice(0, 10) ?? null;
  const url = full.jobOpeningShareUrl ?? posting.url;
  return {
    id: String(posting.id), url, title: posting.jobOpeningName, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
