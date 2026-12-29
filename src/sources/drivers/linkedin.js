// LinkedIn, a job site (not a company board), read through the guest API (no login, no cookies, no challenge-solving).
// The slug is a raw LinkedIn search query string (keywords=Node.js&geoId=102264497&sortBy=DD); f_TPR is refused by parseBoards.
// Search returns 10 cards per page (at most 5 pages are read); the card has no text, so detail() fetches the posting for Vacancies not known yet.
// A stored posting is { id, url, title, company, location, date } (+ detail): badges, "N days ago" and tracking parameters are left out so it hashes stably.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> { description, criteria, applicants }; parse(posting) -> Vacancy.
import * as cheerio from 'cheerio';
import { accessibleFromUkraine } from '../../vacancy/classifier.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'linkedin';
export const rate = 0.2; // requests per second
export const minIntervalMin = 60;
export const detailsPerPass = 10; // a backlog drains over passes; one first pass of ~35 requests already drew a 429
const API = 'https://www.linkedin.com/jobs-guest/jobs/api';
const PAGE = 10;
const MAX_PAGES = 5;
export const jobUrl = (id) => `https://www.linkedin.com/jobs/view/${id}`;
export const searchUrl = (slug, start = 0) => `${API}/seeMoreJobPostings/search?${slug}&start=${start}`;
export const detailUrl = (id) => `${API}/jobPosting/${id}`;
const text = ($el) => $el.text().replace(/\s+/g, ' ').trim();

// A challenge page comes back as 200 with obfuscated JS, so it is told by lacking any posting markup.
export const isJob = (id, body) => body.includes('jobPosting:') || body.includes('top-card-layout') || body.includes('closed-job');
export const isBanned = (body) => !isJob(null, body) && /<script[^>]*>[^<]*_0x[0-9a-f]{4,}/.test(body);
export const isPermanentMiss = () => false;

const remoteSlug = (slug) => /(^|&)f_WT=2(&|$)/.test(slug);

export const parseList = (html, slug = '') => {
  const $ = cheerio.load(html);
  const remote = remoteSlug(slug);
  const items = [];
  $('[data-entity-urn^="urn:li:jobPosting:"]').each((_, el) => {
    const card = $(el);
    const id = card.attr('data-entity-urn').split(':').pop();
    const place = text(card.find('.job-search-card__location'));
    const url = jobUrl(id);
    const posting = {
      id, url,
      title: text(card.find('.base-search-card__title')),
      company: text(card.find('.base-search-card__subtitle')) || null,
      location: remote ? `Remote (${place})` : place,
      date: card.find('time[datetime]').attr('datetime') ?? null,
    };
    items.push({ id, url, posting });
  });
  return items;
};

// get(id, url) -> { status, html }: the shared fetcher, so the site is paced and backed off like the others.
// An empty page (or 400 on a deep start) ends the walk; cards not reachable from Ukraine are dropped before any detail request.
export async function list(slug, { get }) {
  const items = new Map();
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await get(slug, searchUrl(slug, page * PAGE));
    if (r.status === 400 && page > 0) break;
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const cards = parseList(r.html, slug);
    if (!cards.length) break;
    for (const i of cards) if (!items.has(i.id)) items.set(i.id, i);
  }
  return [...items.values()].filter((i) => accessibleFromUkraine({ location: i.posting.location }));
}

export const parseDetail = (html) => {
  const $ = cheerio.load(html);
  const criteria = {};
  $('.description__job-criteria-item').each((_, li) => {
    const k = text($(li).find('.description__job-criteria-subheader'));
    if (k) criteria[k] = text($(li).find('.description__job-criteria-text'));
  });
  const markup = $('.show-more-less-html__markup');
  markup.find('br').replaceWith('\n');
  markup.find('li').each((_, li) => { $(li).prepend('• '); $(li).append('\n'); });
  markup.find('p, div, ul, h1, h2, h3, h4').each((_, el) => { $(el).append('\n'); });
  const description = markup.text().replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const recCard = $('.message-the-recruiter .base-main-card, .message-the-recruiter').first();
  const recLink = recCard.find('a[href*="linkedin.com/in/"]').first().attr('href') ?? null;
  const recruiter_url = recLink ? recLink.split('?')[0].replace(/\/$/, '') : null;
  const recruiter_name = text(recCard.find('.base-main-card__title')) || null;
  const recruiter_title = text(recCard.find('.base-main-card__subtitle')) || null;
  return {
    description, criteria, applicants: text($('.num-applicants__caption')) || null,
    recruiter: (recruiter_name || recruiter_url) ? { name: recruiter_name, title: recruiter_title, url: recruiter_url } : null,
  };
};

export async function detail(slug, { id }, { get }) {
  const r = await get(id, detailUrl(id));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return parseDetail(r.html);
}

// Closed or removed posting -> true, open -> false; anything else (429, a challenge page) cannot tell, so it throws.
export async function isClosed(slug, { id }, { get }) {
  const r = await get(id, detailUrl(id));
  if (r.status === 404) return true;
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  if (r.html.includes('closed-job')) return true;
  if (r.html.includes('top-card-layout')) return false;
  throw new Error('unrecognised posting page');
}

export function parse(posting) {
  const d = posting.detail ?? {};
  const description = d.description ?? '';
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  return {
    id: posting.id, url: posting.url, title: posting.title, company: posting.company ?? null,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date: posting.date, date_published: posting.date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: /^Remote\b/.test(posting.location) ? 'Тільки віддалено' : null,
    location: posting.location,
    apply_form: 'linkedin', apply_url: posting.url,
    recruiter_name: d.recruiter?.name ?? null,
    recruiter_url: d.recruiter?.url ?? null,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
