// SmartRecruiters company boards. The postings list carries no description, so a second request per posting
// (detail) is made by the pass only for Vacancies it does not know yet. A stored posting is the list entry plus `detail`.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> detail JSON; parse(posting, { company }) -> Vacancy.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'smartrecruiters';
const API = 'https://api.smartrecruiters.com/v1/companies';
const PAGE = 100;
export const boardUrl = (slug, offset = 0) => `${API}/${encodeURIComponent(slug)}/postings?limit=${PAGE}&offset=${offset}`;
export const detailUrl = (slug, id) => `${API}/${encodeURIComponent(slug)}/postings/${encodeURIComponent(id)}`;
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
// Requests grow with the board by one page per PAGE postings, not per posting.
export async function list(slug, { get }) {
  const items = [];
  for (let offset = 0, total = 1; offset < total; offset += PAGE) {
    const r = await get(slug, boardUrl(slug, offset));
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const page = JSON.parse(r.html);
    total = page.totalFound;
    for (const posting of page.content) {
      items.push({ id: String(posting.id), url: `https://jobs.smartrecruiters.com/${posting.company.identifier}/${posting.id}`, posting });
    }
    if (!page.content.length) break;
  }
  return items;
}

export async function detail(slug, { id }, { get }) {
  const r = await get(id, detailUrl(slug, id));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html);
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());
const SECTIONS = ['jobDescription', 'qualifications', 'additionalInformation']; // companyDescription is the same boilerplate on every posting

export function parse(posting, { company }) {
  const full = posting.detail ?? posting;
  const sections = full.jobAd?.sections ?? {};
  const description = SECTIONS.map((k) => sections[k] && `${sections[k].title}\n${plain(sections[k].text)}`).filter(Boolean).join('\n\n');
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const loc = posting.location ?? {};
  const country = posting.customField?.find((f) => f.fieldId === 'COUNTRY')?.valueLabel;
  const place = [loc.city, country].filter(Boolean).join(', ');
  const remote = !!loc.remote && !loc.hybrid;
  let mark = null;
  if (remote) mark = 'Remote';
  else if (loc.hybrid) mark = 'Hybrid';
  const location = (mark ? `${place} (${mark})` : place) || null;
  const date = posting.releasedDate?.slice(0, 10) ?? null;
  const url = full.postingUrl ?? `https://jobs.smartrecruiters.com/${posting.company?.identifier}/${posting.id}`;
  return {
    id: String(posting.id), url, title: posting.name, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: full.applyUrl ?? url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
