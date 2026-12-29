// Company career sites without an ATS (own JSON, or plain HTML read by the LLM): one Source, the slug picks the site's adapter.
// Slugs: andersen, epam, dataart, brightgrove, zfort, or "<host>/<rest base>" for a WordPress post type (stepico.com/careers).
// or "html:<list page>[@<vacancy path prefix>]" for a server-rendered career page, read by the LLM (html:www.redtag.pro/careers@/vacancies/).
// Ids are prefixed with the slug: each site numbers its vacancies on its own.
// list(slug) -> [{ id, url, posting }]; detail(slug, item) -> detail JSON or null; parse(posting, { company }) -> Vacancy.
import * as cheerio from 'cheerio';
import { blockText, usd } from '../parse-helpers.js';
import { requirements, experienceYears } from './dou.js';
import { classify } from '../../vacancy/classifier.js';
import { extract } from '../../card/llm.js';

const NOT_RN = '(?![\\s-]*native)';
// Unambiguous JS/TS/Node/web-frontend stack tokens in any case.
const STACK_TEXT_RE = new RegExp(
  `\\b(node\\.?js|nodejs|nest\\.?js|nestjs|express\\.?js|expressjs|fastify|koa\\.?js|hapi\\.?js|adonis\\.?js|trpc` +
  `|react\\.?js${NOT_RN}|reactjs${NOT_RN}|next\\.?js|nextjs|vue(?:\\.?js)?|vuejs|nuxt(?:\\.?js)?|nuxtjs|angular(?:js)?` +
  `|javascript|typescript|ecmascript)\\b`,
  'i',
);
// Capitalized stack tokens in prose (dodges "react to", "express interest", "node of a graph").
const STACK_CASE_RE = new RegExp(`\\b(Node|Nest|Express|React${NOT_RN})\\b`);
// Broader JS/TS/web-dev role signals when present in the heading or URL slug.
const TITLE_SIGNAL_RE = new RegExp(
  `\\b(node|nest|react${NOT_RN}|vue|nuxt|next\\.?js|nextjs|angular|js|ts|javascript|typescript|full[\\s-]?stack|front[\\s-]?end)\\b`,
  'i',
);

// Fast zero-false-negative pre-filter for html:... career pages before spending an LLM extract() call.
// Returns false only when heading, URL and text have zero JS/TS/Node/React/Vue/Angular/Fullstack/Frontend signals.
export function mightBeInSegment(heading, text, url = '') {
  const h = heading ?? '';
  const t = text ?? '';
  const u = String(url ?? '').replace(/[_/-]+/g, ' ');
  if (TITLE_SIGNAL_RE.test(h) || TITLE_SIGNAL_RE.test(u)) return true;
  if (STACK_TEXT_RE.test(h) || STACK_TEXT_RE.test(t) || STACK_CASE_RE.test(t)) return true;
  const skills = requirements(t) ?? [];
  if (skills.length && TITLE_SIGNAL_RE.test(skills.join(' '))) return true;
  return classify({ title: h, skills, description: t }).stack_tier !== null;
}

export const platform = 'site';
export const isBanned = () => false;
export const isJob = (id, body) => /^\s*[[{<]/.test(body);
export const isPermanentMiss = () => false;

const plain = (html) => blockText(cheerio.load(`<div>${html ?? ''}</div>`).root());
const unescape = (html) => cheerio.load(`<div>${html ?? ''}</div>`).text(); // markup escaped once more
const bullets = (lines) => lines?.map((s) => s?.trim()).filter(Boolean).map((s) => `- ${s}`).join('\n') ?? '';
const section = (title, body) => (body ? `${title}\n${body}` : '');
const day = (s) => s?.slice(0, 10) ?? null;

async function json(get, id, url, init) {
  const r = await get(id, url, init);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.html);
}

// Fields every site fills the same way; `skills` are the requirement lines, from the site's own list when it has one.
function vacancy({ description, req, date = null, salary = null, remote = false, ...rest }) {
  const skills = req?.length ? req : requirements(description);
  const exp = experienceYears(skills?.join('\n')) ?? experienceYears(description);
  const cur = { EUR: '€', USD: '$', UAH: '₴' }[salary?.currency] ?? null;
  const min = cur ? salary.min ?? null : null, max = cur ? salary.max ?? null : null;
  return {
    category: null, category_parent: null, is_active: 1, from_archive: 0,
    date, date_published: date, date_updated: null, date_estimated: null,
    salary_raw: cur ? JSON.stringify(salary) : null, salary_min: min, salary_max: max, salary_currency: cur,
    salary_usd_min: usd(min, cur), salary_usd_max: usd(max, cur),
    experience_years: exp?.years ?? null, experience_raw: exp?.raw ?? null,
    work_format: remote ? 'Тільки віддалено' : null,
    apply_form: 'external',
    skills: skills ?? [], requirements_found: skills?.length ? 1 : 0, description,
    ...rest,
  };
}

// Andersen: one request returns every vacancy with its text; without the api-version header the API answers 500.
const andersen = {
  async list(get) {
    const all = await json(get, 'andersen', 'https://asite-api.andersenlab.com/api/integration/recruitment/vacancies',
      { headers: { 'api-version': 'v5', 'accept-language': 'en' } });
    return all.map((p) => ({ id: p.vacancy_id, url: `https://people-andersenlab.com/vacancy/${p.vacancy_id}`, posting: p }));
  },
  parse(p) {
    const blocks = (b) => b?.flatMap((x) => (Array.isArray(x.content) ? x.content : [x.content])).filter(Boolean) ?? [];
    const req = blocks(p.requirements).map((s) => s.trim()).filter(Boolean);
    const description = [
      blocks(p.summary).join('\n'),
      section('Responsibilities', bullets(blocks(p.responsibilities))),
      section('Requirements', bullets(req)),
      section('Nice to have', bullets(blocks(p.niceToHave))),
    ].filter(Boolean).join('\n\n');
    // Ukraine first: the list can name 200+ countries, and only whether Ukraine is in it matters.
    const names = p.lookingLocations.map((l) => l.countryName).sort((a, b) => (b === 'Ukraine') - (a === 'Ukraine'));
    const location = (names.length > 5 ? [...names.slice(0, 5), `+${names.length - 5} more`] : names).join('; ') || null;
    const s = p.salary ?? {};
    return vacancy({
      title: p.name, description, req, location, remote: p.isRemote,
      salary: s.currencyCode ? { min: s.minSalary, max: s.maxSalary, currency: s.currencyCode } : null,
    });
  },
};

// EPAM: the jobs search, filtered to vacancies open in Ukraine; pages of at most 50 with the full text.
const EPAM_UA = '4000741334650021875';
const epam = {
  async list(get) {
    const items = [];
    for (let from = 0, total = 1; from < total; from += 50) {
      const url = `https://careers.epam.com/api/jobs/v2/search/careers-i18n?facets=country%3D${EPAM_UA}&from=${from}&size=50&lang=en&websiteLocale=en-us`;
      const { data } = await json(get, 'epam', url);
      total = data.total;
      for (const p of data.jobs) items.push({ id: p.uid, url: `https://careers.epam.com${p.seo.url}`, posting: p });
      if (!data.jobs.length) break;
    }
    return items;
  },
  parse(p) {
    const c = p.category ?? {};
    const description = [
      plain(p.description),
      section('Responsibilities', bullets(c.responsibilities)),
      section('Requirements', bullets(c.requirements)),
      section('Nice to have', bullets(c.nice_to_have)),
    ].filter(Boolean).join('\n\n');
    // city is null (country-wide) or a list of cities, each with its country
    const place = (p.city?.length ? p.city.map((c) => `${c.name}, ${c.country?.name}`) : (p.country ?? []).map((x) => x.name)).join('; ');
    const remote = p.vacancy_type === 'Remote';
    return vacancy({
      title: p.name, description, req: c.requirements, date: day(p.created_at), remote,
      location: (remote ? `${place} (Remote)` : place) || null,
    });
  },
};

// DataArt: pages of a short list; the text comes from one detail request per new vacancy. No dates anywhere.
const DATAART = 'https://www.dataart.team/dataart-team/api';
const dataart = {
  async list(get) {
    const items = [];
    for (let page = 1, pages = 1; page <= pages; page++) {
      const vacancies = await json(get, 'dataart', `${DATAART}/vacancies/filter-content-page?page=${page}`); // filter-fields-page ignores page
      pages = vacancies.pagesTotal;
      for (const p of vacancies.items.filter((x) => x.slug)) items.push({ id: p.slug, url: p.fullUrl, posting: p }); // the rest are banners
      if (!vacancies.items.length) break;
    }
    return items;
  },
  detail: (get, { posting }) => json(get, posting.slug, `${DATAART}/vacancy/${posting.slug.toLowerCase()}`),
  parse(p) {
    const d = p.detail ?? {};
    const req = [...(d.requirements ?? []), ...(d.additionalRequirements ?? [])].map((s) => s.trim()).filter(Boolean);
    const description = [
      d.positionInfo || p.text,
      section('Technologies', d.technologiesStack),
      section('Responsibilities', bullets(d.responsibilities)),
      section('Requirements', bullets(req)),
    ].filter(Boolean).join('\n\n');
    return vacancy({ title: p.title, description, req, location: p.countriesTags.map((t) => t.title).join('; ') || null });
  },
};

// Brightgrove: a list API with titles only; the text is in the vacancy page's __NEXT_DATA__ (the Next.js data URL changes per build).
const brightgrove = {
  async list(get) {
    const items = [];
    for (let offset = 0, total = 1; offset < total; offset += 100) {
      const page = await json(get, 'brightgrove', `https://portal.brightgrove.com/p/careers/vacancies?poffset=${offset}&plocale=en&plimit=100`);
      total = page.ptotal;
      for (const p of page.list) items.push({ id: p.id, url: `https://careers.brightgrove.com/en/vacancies/${p.slug}`, posting: p });
      if (!page.list.length) break;
    }
    return items;
  },
  async detail(get, { id, url }) {
    const r = await get(id, url);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const m = r.html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error('no __NEXT_DATA__');
    const { recruter: _, ...data } = JSON.parse(m[1]).props.pageProps.data; // the recruiter's contacts are not the vacancy
    return data;
  },
  parse(p) {
    const d = p.detail ?? {};
    const text = (k) => plain(/&lt;/.test(d[k] ?? '') ? unescape(d[k]) : d[k]); // some fields are HTML escaped once more
    const description = [
      section('About the project', text('about_the_project')),
      section('Responsibilities', text('responsibilities')),
      section('Requirements', text('requirements')),
    ].filter(Boolean).join('\n\n');
    return vacancy({ title: p.title, description, location: d.location ?? p.subtitle ?? null, remote: false });
  },
};

// Zfort: the Gatsby page data of /vacancy/ lists open vacancies (Zoho Recruit ids); each has its own page data with the text.
// The detail path is the designation slugified plus the id: "IT Recruiter", ZR_632_JOB -> it-recruiter-zr-632-job.
const ZFORT = 'https://www.zfort.com.ua';
const zfortPath = (p) => `${(p.designation ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${p.jobOpeningId.toLowerCase().replace(/_/g, '-')}`;
const zfort = {
  async list(get) {
    const page = await json(get, 'zfort', `${ZFORT}/page-data/vacancy/page-data.json`);
    return page.result.data.allZohoVacancy.edges.map(({ node: p }) => ({ id: p.jobOpeningId, url: `${ZFORT}/vacancy-details/${zfortPath(p)}`, posting: p }));
  },
  detail: async (get, { id, posting }) => (await json(get, id, `${ZFORT}/page-data/vacancy-details/${zfortPath(posting)}/page-data.json`)).result.data.zohoVacancy,
  parse(p) {
    const d = p.detail ?? {};
    return vacancy({ title: p.postingTitle, description: plain(d.jobDescription), location: null });
  },
};

// WordPress post type over the REST API, e.g. stepico.com/careers: pages of 100 with the rendered text.
const wordpress = (slug) => {
  const [host, base] = slug.split('/');
  return {
    async list(get) {
      const items = [];
      for (let page = 1; ; page++) {
        const posts = await json(get, slug, `https://${host}/wp-json/wp/v2/${base}?per_page=100&page=${page}`);
        for (const p of posts) items.push({ id: p.id, url: p.link, posting: p });
        if (posts.length < 100) break;
      }
      return items;
    },
    parse: (p) => vacancy({ title: unescape(p.title.rendered), description: plain(p.content.rendered), date: day(p.date), location: null }),
  };
};

// Career pages with server-rendered HTML, e.g. html:www.redtag.pro/careers@/vacancies/: the list page and the path prefix
// of its vacancy links (default: the list path). A vacancy link is one path segment under the prefix; its text comes later.
const html = (slug) => {
  const [page, prefix] = slug.slice('html:'.length).split('@');
  const listUrl = `https://${page}`;
  const { host, pathname } = new URL(listUrl);
  const under = `/${(prefix ?? pathname).replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
  // ponytail: only WordPress-style /page/N paging; a site paging by ?page= or "load more" shows its first page only.
  const paged = new RegExp(`^${pathname.replace(/\/$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/page/\\d+/?$`);
  return {
    async list(get) {
      const items = [];
      const queue = [listUrl], seen = new Set(queue);
      while (queue.length) {
        const r = await get(slug, queue.shift());
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const $ = cheerio.load(r.html);
        $('a[href]').each((_, a) => {
          const u = new URL($(a).attr('href'), listUrl);
          if (u.host !== host) return;
          const next = `${u.origin}${u.pathname}`;
          if (paged.test(u.pathname)) {
            if (!seen.has(next)) { seen.add(next); queue.push(next); }
            return;
          }
          const rest = u.pathname.startsWith(under) ? u.pathname.slice(under.length).replace(/\/$/, '') : '';
          if (rest && !rest.includes('/')) items.push({ id: rest, url: next, posting: { id: rest } });
        });
      }
      // A redesign, a wrong prefix or a 200 bot challenge looks the same as "no openings": fail rather than close every Vacancy.
      // ponytail: a site that truly has no openings fails too, so its last Vacancies close only once a new one shows up.
      if (!items.length) throw new Error(`no vacancy links under ${under} on ${listUrl}`);
      return items;
    },
    // The page text (without scripts and site chrome) is the description; the LLM reads title, location, remote and salary from it.
    async detail(get, { id, url }, { llm }) {
      const r = await get(id, url);
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const $ = cheerio.load(r.html);
      $('script, style, noscript, svg, iframe, form').remove();
      // Site chrome only: a <header> inside the article is where many pages keep the title and location.
      $('nav, header, footer').filter((_, e) => !$(e).parents('main, article').length).remove();
      const text = blockText($('main').length ? $('main') : $('body'));
      const heading = $('h1').first().text().trim() || $('title').first().text().trim() || null; // the title if the LLM fails
      if (!llm || !mightBeInSegment(heading, text, url)) {
        return { heading, text, extracted: null, prompt_version: null };
      }
      if (llm.left?.() === 0) throw new Error('LLM budget for this pass is spent, next pass');
      const { result, promptVersion } = await extract(text, { run: llm });
      return { heading, text, extracted: result, prompt_version: promptVersion };
    },
    parse(p) {
      const d = p.detail ?? {}, x = d.extracted ?? {};
      return vacancy({
        title: x.title ?? d.heading, description: d.text, location: x.location ?? null, remote: x.remote === true, salary: x.salary,
        is_active: x.vacancy === false ? 0 : 1, // a page under the prefix that is not a job opening: stored, never a Card
      });
    },
  };
};

const SITES = { andersen, epam, dataart, brightgrove, zfort };
const site = (slug) => SITES[slug] ?? (slug.startsWith('html:') ? html(slug) : null) ?? (slug.includes('/') ? wordpress(slug) : null)
  ?? (() => { throw new Error(`unknown site "${slug}"`); })();
const key = (slug, id) => `${slug}:${id}`;

// get(id, url, init) -> { status, html }: the shared fetcher, so sites are paced and backed off like the boards.
// Deduplicated by id, so a vacancy a paged site shows twice is one item.
export async function list(slug, { get }) {
  const items = new Map();
  for (const i of await site(slug).list(get)) {
    const id = key(slug, i.id);
    if (!items.has(id)) items.set(id, { ...i, id, posting: { ...i.posting, site: slug, url: i.url } });
  }
  return [...items.values()];
}

// Asked by the pass only for vacancies it does not know yet; sites whose list carries the text need none.
export async function detail(slug, item, { get, llm }) {
  const s = site(slug);
  return s.detail ? s.detail(get, item, { llm }) : null;
}

export function parse(posting, { company }) {
  const { site: slug, url } = posting;
  const rawId = { andersen: 'vacancy_id', epam: 'uid', dataart: 'slug', brightgrove: 'id', zfort: 'jobOpeningId' }[slug] ?? 'id';
  const j = site(slug).parse(posting);
  return { ...j, title: j.title?.trim(), id: key(slug, posting[rawId]), url, apply_url: url, company };
}
