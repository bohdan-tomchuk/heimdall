// PeopleForce company boards. careers.json lists every open vacancy in one request but carries no text, so a second
// request per vacancy (detail) is made by the pass only for Vacancies it does not know yet. A stored posting is the list entry plus `detail`.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> detail JSON; parse(posting, { company }) -> Vacancy.
import * as cheerio from 'cheerio';
import { blockText } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';

export const platform = 'peopleforce';
const host = (slug) => `https://${encodeURIComponent(slug)}.peopleforce.io`;
export const boardUrl = (slug) => `${host(slug)}/careers.json`;
export const detailUrl = (slug, id) => `${host(slug)}/careers/v/${encodeURIComponent(id)}.json`;
export const isBanned = () => false;
export const isJob = (id, body) => /^\s*[[{]/.test(body);
export const isPermanentMiss = () => false;

const cleanUrl = (u) => u?.replace(/\?.*$/, '') ?? null;

// get(id, url) -> { status, html }: the shared fetcher, so boards are paced and backed off like the sites.
// The endpoint is undocumented: an unexpected shape throws, so the board counts as not answered and closes nothing.
export async function list(slug, { get }) {
  const r = await get(slug, boardUrl(slug));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const body = JSON.parse(r.html);
  if (!Array.isArray(body) || body.some((p) => !p || p.id == null || typeof p.title !== 'string')) {
    throw new Error('unexpected careers.json shape');
  }
  return body.map((posting) => ({ id: String(posting.id), url: cleanUrl(posting.vacancy_url), posting }));
}

export async function detail(slug, { id }, { get }) {
  const r = await get(id, detailUrl(slug, id));
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html);
}

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());

export function parse(posting, { company }) {
  const full = posting.detail ?? posting;
  const description = plain(full.description_html) || (full.description_plain ?? '').trim();
  const req = requirements(description);
  const exp = experienceYears(req?.join('\n')) ?? experienceYears(description);
  const location = posting.location?.name ?? null;
  const remote = /remote|віддален/i.test(`${posting.work_type ?? ''} ${location ?? ''}`);
  const date = posting.created_at ? new Date(posting.created_at).toISOString().slice(0, 10) : null;
  const url = cleanUrl(posting.vacancy_url);
  return {
    id: String(posting.id), url, title: posting.title, company,
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: null, salary_min: null, salary_max: null, salary_currency: null, salary_usd_min: null, salary_usd_max: null,
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    location,
    apply_form: 'external', apply_url: posting.apply_url ?? url,
    skills: req ?? [], requirements_found: req ? 1 : 0, description,
  };
}
