// Breezy company boards. /json lists every open position without text, so a second request per position (detail) is made by the pass
// only for Vacancies it does not know yet. A stored posting is the list entry plus `detail` (the JobPosting JSON-LD of the position page).
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> JSON-LD; parse(posting, { company }) -> Vacancy.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'breezy';
export const boardUrl = (slug) => `https://${encodeURIComponent(slug)}.breezy.hr/json`;
export const isBanned = () => false;
export const isJob = (id, body) => /^\s*[[<]/.test(body);
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const body = JSON.parse(r.html);
  if (!Array.isArray(body)) throw new Error('unexpected /json shape');
  return body.map((posting) => ({ id: String(posting.id), url: posting.url, posting }));
}

export const parseOffer = (html) => {
  const $ = cheerio.load(html);
  for (const el of $('script[type="application/ld+json"]').get()) {
    let data;
    try { data = JSON.parse($(el).text()); } catch { continue; }
    if (data?.['@type'] === 'JobPosting') return data;
  }
  // Some custom career themes (BetterMe) drop the JSON-LD but keep the text in .description.
  const description = $('.description').first().html()?.trim();
  if (description) return { description };
  throw new Error('no JobPosting on the position page');
};

export async function detail(slug, { url }, { get }) {
  const r = await get(url, url);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return parseOffer(r.html);
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const description = plain(posting.detail?.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const loc = posting.location ?? {};
  const location = [loc.city, loc.country?.name ?? loc.name].filter(Boolean).join(', ') || null;
  const remote = loc.is_remote === true || posting.detail?.jobLocationType === 'TELECOMMUTE';
  const date = posting.published_date?.slice(0, 10) ?? null;
  return {
    id: String(posting.id), url: posting.url, title: posting.name, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: posting.salary || null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
