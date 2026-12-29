// Teamtailor career sites. The slug is the site host (career.avenga.com); its jobs.rss carries every open job with its full text.
// list(slug) -> [{ id, url, posting }]; parse(posting, { company }) -> Vacancy. Dates are exact (pubDate).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'teamtailor';
export const boardUrl = (slug, offset = 0) => `https://${slug}/jobs.rss${offset ? `?offset=${offset}` : ''}`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('<');
export const isPermanentMiss = () => false;

// One RSS item -> a plain posting, so it is stored and hashed as JSON like the other boards' postings.
const item = ($, el) => {
  const $el = $(el);
  const text = (sel) => $el.children(sel).text().trim() || null;
  return {
    id: text('guid'), title: text('title'), link: text('link'), pubDate: text('pubDate'),
    remoteStatus: text('remoteStatus'), department: text('tt\\:department'), role: text('tt\\:role'),
    locations: $el.find('tt\\:location').map((_, l) => ({
      name: $(l).children('tt\\:name').text().trim() || null,
      city: $(l).children('tt\\:city').text().trim() || null,
      country: $(l).children('tt\\:country').text().trim() || null,
    })).get(),
    description: $el.children('description').text(),
  };
};

export const parseFeed = (xml) => {
  const $ = cheerio.load(xml, { xml: true });
  return $('item').map((_, el) => item($, el)).get();
};

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
// The feed gives 100 items per request; ?offset= pages on until a page brings nothing new.
export async function list(slug, { get }) {
  const seen = new Map();
  for (;;) {
    const r = await get(slug, boardUrl(slug, seen.size));
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const page = parseFeed(r.html).filter((p) => !seen.has(p.id));
    if (!page.length) break;
    for (const p of page) seen.set(p.id, p);
  }
  return [...seen.values()].map((posting) => ({ id: posting.id, url: posting.link, posting }));
}

// `description` is HTML (the XML escaping is already undone by .text()).
const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const description = plain(posting.description);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const location = posting.locations.map((l) => [l.city ?? l.name, l.country].filter(Boolean).join(', ')).filter(Boolean).join('; ') || null;
  const date = posting.pubDate ? new Date(posting.pubDate).toISOString().slice(0, 10) : null;
  return {
    id: posting.id, url: posting.link, title: posting.title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: posting.remoteStatus === 'fully' ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.link,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
