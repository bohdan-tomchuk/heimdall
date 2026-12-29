// Workday company boards (CXS API). Slug is "<tenant host>/<site>", e.g. lnw.wd5/SciPlayExternalCareersSite.
// The jobs list (POST, paged) carries no description or date, so a second request per posting (detail) is made by the pass
// only for Vacancies it does not know yet. A stored posting is the list entry plus `detail` (the CXS jobPostingInfo).
// Ids are prefixed with the tenant host: requisition numbers are only unique within a tenant.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> detail JSON; parse(posting, { company }) -> Vacancy.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'workday';
const PAGE = 20; // the CXS API rejects larger pages
export const isBanned = () => false;
export const isJob = (id, body) => body.trimStart().startsWith('{');
export const isPermanentMiss = () => false;

const split = (slug) => {
  const [host, site] = slug.split('/');
  return { host, site, tenant: host.split('.')[0] };
};
const origin = (host) => `https://${host}.myworkdayjobs.com`;
const cxs = (slug) => {
  const { host, site, tenant } = split(slug);
  return `${origin(host)}/wday/cxs/${tenant}/${site}`;
};
export const boardUrl = (slug) => `${cxs(slug)}/jobs`;
export const detailUrl = (slug, externalPath) => `${cxs(slug)}${externalPath}`;
const publicUrl = (slug, externalPath) => {
  const { host, site } = split(slug);
  return `${origin(host)}/${site}${externalPath}`;
};
// "/job/Kiev-Ukraine/Senior-Unity-Developer_R322833" -> "R322833"
const requisition = (externalPath) => externalPath.split('_').pop();
const idOf = (slug, externalPath) => `${split(slug).host}:${requisition(externalPath)}`;

// get(id, url, init) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
// Requests grow with the board by one page per PAGE postings, not per posting.
export async function list(slug, { get }) {
  const items = [];
  for (let offset = 0, total = 1; offset < total; offset += PAGE) {
    const body = JSON.stringify({ appliedFacets: {}, limit: PAGE, offset, searchText: '' });
    const r = await get(slug, boardUrl(slug), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const page = JSON.parse(r.html);
    if (offset === 0) total = page.total; // later pages report 0
    for (const { postedOn: _, ...posting } of page.jobPostings) { // "Posted 2 Days Ago" changes daily and would make a Revision every pass
      items.push({ id: idOf(slug, posting.externalPath), url: publicUrl(slug, posting.externalPath), posting });
    }
    if (!page.jobPostings.length) break;
  }
  return items;
}

export async function detail(slug, { id, posting }, { get }) {
  const r = await get(id, detailUrl(slug, posting.externalPath), { headers: { Accept: 'application/json' } });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html).jobPostingInfo;
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const full = posting.detail ?? {};
  const description = plain(full.jobDescription);
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const place = full.location ?? posting.locationsText ?? '';
  const remote = full.remoteType === 'Remote';
  let mark = null;
  if (remote) mark = 'Remote';
  else if (full.remoteType === 'Hybrid') mark = 'Hybrid';
  const location = (mark && place ? `${place} (${mark})` : place) || null;
  const date = full.startDate ?? null;
  const url = full.externalUrl ?? null;
  return {
    url, title: full.title ?? posting.title, company,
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
