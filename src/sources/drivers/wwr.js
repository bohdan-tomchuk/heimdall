// We Work Remotely, a job site (not a company board). The slug is a development category; its RSS carries every open listing with the full text.
// list(slug) -> [{ id, url, posting }]; parse(posting) -> Vacancy. The Publisher comes from the listing title ("Company: Title"), not from the list row.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'wwr';
export const boardUrl = (slug) => `https://weworkremotely.com/categories/remote-${slug}-jobs.rss`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('<');
export const isPermanentMiss = () => false;

export const parseFeed = (xml) => {
  const $ = cheerio.load(xml, { xml: true });
  return $('item').map((_, el) => {
    const text = (sel) => $(el).children(sel).text().trim() || null;
    return { id: text('guid'), title: text('title'), link: text('link'), region: text('region'), country: text('country'), pubDate: text('pubDate'), description: $(el).children('description').text() };
  }).get();
};

// get(id, url) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return parseFeed(r.html).map((posting) => ({ id: posting.id, url: posting.link, posting }));
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

// The country list, when given, is the real restriction ("Anywhere in the World" region with country "🇺🇸 United States" is US-only).
// Otherwise "Anywhere in the World" is plain Remote; any other region is a restriction that accessibleFromUkraine reads.
const locationOf = (region, country) => {
  const countries = country?.replace(/\p{Regional_Indicator}/gu, '').replace(/\s+/g, ' ').trim();
  if (countries) return `Remote (${countries})`;
  return !region || /^anywhere\b/i.test(region) ? 'Remote' : `Remote (${region})`;
};

export function parse(posting) {
  const [, company, title] = posting.title.match(/^([^:]+):\s*(.+)$/) ?? [];
  const description = plain(posting.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const date = posting.pubDate ? new Date(posting.pubDate).toISOString().slice(0, 10) : null;
  return {
    id: posting.id, url: posting.link, title: title ?? posting.title, company: company ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: 'Тільки віддалено',
    location: locationOf(posting.region, posting.country),
    apply_form: 'external', apply_url: posting.link,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
