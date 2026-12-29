// Oracle Recruiting Cloud (Candidate Experience) sites. The slug is "<tenant host>/<siteNumber>" (ialmme.fa.ocs.oraclecloud.com/CX_1001).
// The public hcmRestApi lists open requisitions without text, so detail asks one requisition's full record; the stored posting is the list entry plus `detail`.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> detail JSON; parse(posting, { company }) -> Vacancy. Dates are exact (PostedDate).
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'oracle';
const PAGE = 200;
const split = (slug) => {
  const m = slug.match(/^([a-z0-9.-]+)\/([A-Za-z0-9_]+)$/);
  if (!m) throw new Error(`oracle slug must be host/siteNumber, got "${slug}"`);
  return { host: m[1], site: m[2] };
};
const api = (host) => `https://${host}/hcmRestApi/resources/latest`;
export const boardUrl = (slug, offset = 0) => {
  const { host, site } = split(slug);
  return `${api(host)}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations`
    + `&finder=findReqs;siteNumber=${site},limit=${PAGE},offset=${offset},sortBy=POSTING_DATES_DESC`;
};
export const detailUrl = (slug, id) => {
  const { host, site } = split(slug);
  return `${api(host)}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${encodeURIComponent(id)}%22,siteNumber=${site}`;
};
// The tenant's own Candidate Experience page; a company's vanity domain (explore-jobs.ciklum.com) fronts the same page.
export const jobUrl = (slug, id) => {
  const { host, site } = split(slug);
  return `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${encodeURIComponent(id)}`;
};
export const isBanned = () => false;
export const isJob = (id, body) => /^\s*\{/.test(body);
export const isPermanentMiss = () => false;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
// Pages by offset until TotalJobsCount is reached or a page brings nothing new. An unexpected shape throws, so the board closes nothing.
// The REST API answers 406 to the shared HTML Accept header.
const JSON_ACCEPT = { headers: { Accept: 'application/json' } };

export async function list(slug, { get }) {
  const seen = new Map();
  for (;;) {
    const r = await get(slug, boardUrl(slug, seen.size), JSON_ACCEPT);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const search = JSON.parse(r.html)?.items?.[0];
    if (!Array.isArray(search?.requisitionList) || typeof search.TotalJobsCount !== 'number'
      || search.requisitionList.some((p) => !p?.Id || typeof p.Title !== 'string')) {
      throw new Error('unexpected recruitingCEJobRequisitions shape');
    }
    const page = search.requisitionList.filter((p) => !seen.has(p.Id));
    for (const p of page) seen.set(p.Id, p);
    if (!page.length || seen.size >= search.TotalJobsCount) break;
  }
  return [...seen.values()].map((posting) => ({ id: posting.Id, url: jobUrl(slug, posting.Id), posting: { ...posting, url: jobUrl(slug, posting.Id) } }));
}

export async function detail(slug, { id }, { get }) {
  const r = await get(id, detailUrl(slug, id), JSON_ACCEPT);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const d = JSON.parse(r.html)?.items?.[0];
  if (!d || String(d.Id) !== String(id)) throw new Error(`requisition ${id} not in detail response`);
  return d;
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const full = posting.detail ?? posting;
  const description = [full.ExternalDescriptionStr, full.ExternalResponsibilitiesStr, full.ExternalQualificationsStr]
    .map(plain).filter(Boolean).join('\n\n');
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const location = [posting.PrimaryLocation, ...(posting.secondaryLocations ?? []).map((l) => l.Name)].filter(Boolean).join('; ') || null;
  const date = posting.PostedDate ?? null;
  return {
    id: posting.Id, url: posting.url, title: posting.Title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: posting.WorkplaceTypeCode === 'ORA_REMOTE' ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
