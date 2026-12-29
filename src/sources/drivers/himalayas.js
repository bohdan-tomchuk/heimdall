// Himalayas, a job site (not a company board). The slug is a search query (node, "full stack"); the search API returns the full HTML text, 20 per page.
// The query always carries country=Ukraine, so the site itself drops postings restricted to other countries; parse still states the restriction in the location.
// list(slug) -> [{ id, url, posting }]; parse(posting) -> Vacancy. The Publisher is the posting's companyName. The Card links to the Himalayas page.
// Fast paging gets a 429, so every page goes through the shared fetcher.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'himalayas';
export const rate = 0.2; // requests per second: 1 per second got a 429 on page 3
export const minIntervalMin = 60;
const PAGE = 20, MAX_PAGES = 15;
export const boardUrl = (slug, page = 1) =>
  `https://himalayas.app/jobs/api/search?q=${encodeURIComponent(slug)}&country=Ukraine&sort=recent&page=${page}`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
export async function list(slug, { get }) {
  const items = new Map();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await get(slug, boardUrl(slug, page));
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const jobs = JSON.parse(r.html).jobs;
    if (!Array.isArray(jobs)) throw new Error('unexpected search shape');
    for (const posting of jobs) items.set(idOf(posting), { id: idOf(posting), url: posting.guid, posting });
    if (jobs.length < PAGE) break;
  }
  return [...items.values()];
}

// guid is https://himalayas.app/companies/<company>/jobs/<job>: the path after /companies/ is unique and stable.
const idOf = (p) => p.guid.replace(/^.*\/companies\//, '');

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

// No restriction list means worldwide. A list naming Ukraine is open to the Owner and shortened; any other list is kept whole so the classifier rejects it.
function locationOf(countries) {
  if (!countries?.length) return 'Remote (Worldwide)';
  if (!countries.includes('Ukraine')) return `Remote (${countries.join(', ')})`;
  return countries.length === 1 ? 'Remote (Ukraine)' : `Remote (Ukraine and ${countries.length - 1} more countries)`;
}

const salaryOf = (p) => {
  const { minSalary: lo, maxSalary: hi, currency, salaryPeriod } = p;
  if (lo == null && hi == null) return null;
  return `${[...new Set([lo, hi].filter((x) => x != null))].join('–')} ${currency ?? ''}${salaryPeriod ? `/${salaryPeriod}` : ''}`.trim();
};

export function parse(posting) {
  const description = plain(posting.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const date = posting.pubDate ? new Date(posting.pubDate * 1000).toISOString().slice(0, 10) : null;
  return {
    id: idOf(posting), url: posting.guid, title: posting.title, company: posting.companyName ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: salaryOf(posting), salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: 'Тільки віддалено',
    location: locationOf(posting.locationRestrictions),
    apply_form: 'external', apply_url: posting.applicationLink ?? posting.guid,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
