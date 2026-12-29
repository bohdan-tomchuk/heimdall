// Wellfound, a job site (not a company board). The slug is a role (full-stack-engineer); /role/r/<slug> is a server-rendered Next.js page whose
// embedded Apollo state carries the listings (JobListingSearchResult:<id>) with the full text, grouped under their startups, so there is no detail step.
// The site sits behind Cloudflare Turnstile: a challenge page is a ban (isBanned), never worked around.
// list(slug) -> [{ id, url, posting }]; parse(posting) -> Vacancy. The Publisher is the startup's name.
import * as cheerio from 'cheerio';
import { requirements, experienceYears } from './dou.js';

export const platform = 'wellfound';
const SITE = 'https://wellfound.com';
const MAX_PAGES = 100;
export const boardUrl = (slug, page = 1) => `${SITE}/role/r/${encodeURIComponent(slug)}${page > 1 ? `?page=${page}` : ''}`;
export const jobUrl = (id, slug) => `${SITE}/jobs/${id}-${slug}`;
export const isJob = (id, body) => body.includes('id="__NEXT_DATA__"');
// The real page carries a Turnstile script too, so a challenge is told by having no page data at all.
export const isBanned = (body) => !isJob(null, body) && /challenge-platform|cf-chl|cf-turnstile|Just a moment/i.test(body);
export const isPermanentMiss = () => false;

const apolloData = (html) => {
  const $ = cheerio.load(html);
  const next = $('script#__NEXT_DATA__').text();
  if (!next) throw new Error('no page data');
  return JSON.parse(next).props.pageProps.apolloState.data;
};

// -> { pageCount, items }: every listing of the page's startups, in page order.
export const parseList = (html) => {
  const data = apolloData(html);
  const results = Object.entries(data.ROOT_QUERY?.talent ?? {}).find(([k]) => k.startsWith('seoLandingPageJobSearchResults'))?.[1];
  if (!results) throw new Error('no search results on the page');
  const items = [];
  for (const { __ref } of results.startups) {
    const startup = data[__ref];
    for (const { __ref: ref } of startup.highlightedJobListings ?? []) {
      const j = data[ref];
      if (!j) continue;
      const url = jobUrl(j.id, j.slug);
      items.push({
        id: j.id, url,
        posting: {
          id: j.id, url, title: j.title, company: startup.name, posted: j.liveStartAt, remote: j.remote,
          locations: j.locationNames, acceptedRemote: j.acceptedRemoteLocationNames, compensation: j.compensation,
          yearsMin: j.yearsExperienceMin, description: j.description,
        },
      });
    }
  }
  return { pageCount: results.pageCount, items };
};

// get(id, url) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
// Past the last page the site redirects to the first, so a page with nothing new ends the walk too.
export async function list(slug, { get }) {
  const items = new Map();
  for (let page = 1, pages = 1; page <= Math.min(pages, MAX_PAGES); page++) {
    const r = await get(slug, boardUrl(slug, page));
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const parsed = parseList(r.html);
    pages = parsed.pageCount ?? 1;
    const fresh = parsed.items.filter((i) => !items.has(i.id));
    if (!fresh.length) break;
    for (const i of fresh) items.set(i.id, i);
  }
  return [...items.values()];
}

// Where the role may be worked from: the accepted remote places, else the listed ones; none is plain Remote.
const locationOf = (p) => {
  const places = (p.acceptedRemote?.length ? p.acceptedRemote : p.locations ?? []).filter((n) => !/^remote$/i.test(n));
  return places.length ? `Remote (${places.join(', ')})` : 'Remote';
};

export function parse(posting) {
  const description = (posting.description ?? '').trim();
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const date = posting.posted ? new Date(posting.posted * 1000).toISOString().slice(0, 10) : null;
  return {
    id: posting.id, url: posting.url, title: posting.title, company: posting.company ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: posting.compensation || null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? (posting.yearsMin || null), experience_raw: exp?.raw ?? null,
    work_format: posting.remote ? 'Тільки віддалено' : null,
    location: locationOf(posting),
    apply_form: 'external', apply_url: posting.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
