// Jobgether, a job site (not a company board). The slug is a skill page (software-development); the list is a few numbered pages of
// offer links with no text, so a second request per offer (detail) is made by the pass only for Vacancies it does not know yet.
// A stored posting is { id, url, detail }, where detail is the JobPosting JSON-LD of the offer page (without the per-state job locations).
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> JSON-LD; parse(posting) -> Vacancy. The Publisher is the hiring organization.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'jobgether';
const SITE = 'https://jobgether.com';
const MAX_PAGES = 30;
export const boardUrl = (slug, page = 1) => `${SITE}/search-offers/${page}?skill=${encodeURIComponent(slug)}`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('<');
export const isPermanentMiss = () => false;

const OFFER = /^\/offer\/([0-9a-f]{24})-/;

export const parseList = (html) => {
  const $ = cheerio.load(html);
  const items = new Map();
  $('a[href^="/offer/"]').each((_, a) => {
    const href = $(a).attr('href');
    const id = href.match(OFFER)?.[1];
    if (!id || items.has(id)) return;
    const url = SITE + href;
    items.set(id, { id, url, posting: { id, url } });
  });
  return [...items.values()];
};

// get(id, url) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
// Past the last page the site redirects to the last one, so a page with nothing new ends the walk.
export async function list(slug, { get }) {
  const items = new Map();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await get(slug, boardUrl(slug, page));
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const fresh = parseList(r.html).filter((i) => !items.has(i.id));
    if (!fresh.length) break;
    for (const i of fresh) items.set(i.id, i);
  }
  return [...items.values()];
}

export const parseOffer = (html) => {
  const $ = cheerio.load(html);
  for (const el of $('script[type="application/ld+json"]').get()) {
    let data;
    try { data = JSON.parse($(el).text()); } catch { continue; }
    if (data?.['@type'] !== 'JobPosting') continue;
    const { jobLocation: _, ...posting } = data;
    return posting;
  }
  throw new Error('no JobPosting on the offer page');
};

export async function detail(slug, { url }, { get }) {
  const r = await get(url, url);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return parseOffer(r.html);
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

// The description opens with "offer is available from: <regions>"; the structured country codes are only a fallback.
const locationOf = (d) => {
  const from = d.description?.match(/offer is available from:\s*([^<\n]+)/i)?.[1].trim();
  if (from) return `Remote (${from})`;
  const names = new Intl.DisplayNames('en', { type: 'region' });
  const countries = (d.applicantLocationRequirements ?? []).map((c) => { try { return names.of(c.name); } catch { return c.name; } });
  return `Remote (${countries.join(', ') || 'Worldwide'})`;
};

const salaryOf = (s) => {
  const v = s?.value;
  if (!v?.minValue) return null;
  const range = v.maxValue && v.maxValue !== v.minValue ? `${v.minValue}–${v.maxValue}` : `${v.minValue}`;
  return `${range} ${s.currency}/${String(v.unitText ?? 'year').toLowerCase()}`;
};

export function parse(posting) {
  const d = posting.detail ?? {};
  const description = plain(d.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const posted = d.datePosted ? new Date(d.datePosted) : null;
  const date = posted && !isNaN(posted) ? posted.toISOString().slice(0, 10) : null;
  return {
    id: posting.id, url: posting.url, title: d.title, company: d.hiringOrganization?.name ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: salaryOf(d.baseSalary), salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: 'Тільки віддалено',
    location: locationOf(d),
    apply_form: 'external', apply_url: posting.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
