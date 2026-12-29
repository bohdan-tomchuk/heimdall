// Djinni driver. Fetch: walk job IDs upward from START_ID until END_STREAK IDs past the newest job.
// Parse: aside facts + skills; closed jobs have no date, so it's interpolated from anchors.json (ID -> date).
import { readFileSync, existsSync } from 'node:fs';
import { estimateDate, uaDate, UA_DATE, parseSalary, usd, blockText } from '../parse-helpers.js';

// ---------- fetch ----------
const START_ID = +(process.env.START_ID ?? 617000);
const END_ID = +(process.env.END_ID ?? Infinity);
const EST_END = +(process.env.EST_END ?? 851000); // only for the ETA line
const END_STREAK = +(process.env.END_STREAK ?? 500);

let done, maxOk, cursor = START_ID;

export function init(db, ctx) {
  done = ctx.done;
  maxOk = db.prepare("SELECT max(id) AS m FROM raw WHERE source = 'djinni' AND status = 200").get().m ?? START_ID;
  // 404s past the newest job = IDs not created yet at the last run, not missing jobs. Re-probe them so a re-run picks up new jobs.
  for (const id of done) if (id > maxOk) done.delete(id);
  return `ids ${START_ID}..${END_ID === Infinity ? 'end' : END_ID}, newest job so far ${maxOk}`;
}

export async function next({ inflight, sleep }) {
  for (;;) {
    while (done.has(cursor)) cursor++;
    if (cursor <= Math.min(END_ID, maxOk + END_STREAK)) { const id = cursor++; return { id, urls: [`https://djinni.co/jobs/${id}-x/`] }; }
    if (inflight() === 0) return null;
    await sleep(1000); // in-flight requests may still move maxOk forward
  }
}

export const onSaved = (id, status) => { if (status === 200) maxOk = Math.max(maxOk, id); };
export const isJob = (id, html) => html.includes(`data-job-id="${id}"`);
export const isBanned = (html) => html.length < 500 && html.includes('has been blocked'); // HTTP 200, one-line body
// Live mode: the general feed of newest jobs (all categories, ~100 items) -> [{ id, url }].
export const feedUrl = 'https://djinni.co/jobs/rss/';
export const parseFeed = (xml) => [...xml.matchAll(/<link>(https:\/\/djinni\.co\/jobs\/(\d+)-[^<]*)<\/link>/g)].map((m) => ({ id: +m[2], url: m[1] }));
// Gap catch-up: Djinni ids are dense, so everything between the newest known id and the feed's newest id that the feed doesn't show.
export function catchupItems({ lastId, feed }) {
  const inFeed = new Set(feed.map((f) => f.id));
  const newest = Math.max(0, ...inFeed);
  const out = [];
  for (let id = lastId + 1; id <= newest; id++) {
    if (!inFeed.has(id)) out.push({ id, url: `https://djinni.co/jobs/${id}-x/` });
  }
  return out;
}
export const isPermanentMiss = () => false;
// Apply form: Djinni's own form (#apply_form) or none (closed).
export const applyForm = ($) => ($('#apply_form').length ? { form: 'djinni', url: null } : { form: null, url: null });
export const position = () => `id ${cursor}`;
export const left = () => Math.max(0, EST_END - Math.max(START_ID, cursor));
export const doneMsg = () => (cursor > END_ID ? `reached END_ID ${END_ID}` : `no jobs for ${END_STREAK} IDs past ${maxOk}`);

// ---------- parse ----------
let anchors = [];
export function prepare() {
  const f = new URL('../anchors.json', import.meta.url);
  anchors = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
}

export function parseJob({ id, url, html, fetchedAt, $ }) {
  const clean = (s) => s.replace(/\s+/g, ' ').trim();
  const txt = (el) => clean($(el).text());
  const body = clean($('body').text());

  const h1 = $('h1').first().clone();
  h1.find('.badge').remove();
  const title = txt(h1);

  let ld = {};
  $('script[type="application/ld+json"]').each((_, s) => {
    try { const j = JSON.parse($(s).text()); if (j['@type'] === 'JobPosting') ld = j; } catch {}
  });

  const pageTitle = $('title').text().trim();
  const companyLink = $('header a[href*="/jobs/company-"]');
  const company = companyLink.map((_, a) => txt(a)).get().find(Boolean)
    ?? ld.hiringOrganization?.name
    ?? pageTitle.match(/ в (.+?) – Djinni$/)?.[1] ?? null;
  const company_slug = companyLink.attr('href')?.match(/company-([^/]+)/)?.[1] ?? null;

  const crumbs = $('ol.breadcrumb li [itemprop="name"]').map((_, e) => txt(e)).get().slice(1);
  const category = txt($('#job_extra_info .fw-medium').first()) || crumbs.at(-1) || null;

  // Aside, first card list: experience, salary, work format, location, languages.
  const aside = $('aside .card-body').first();
  const facts = aside.children('ul').first().children('li');
  const factTexts = facts.map((_, li) => txt($(li).children('div, strong').first())).get().filter(Boolean);
  const expText = factTexts.find((t) => /досвід/i.test(t)) ?? null;
  const experience_years = expText == null ? null : /без досвіду/i.test(expText) ? 0 : +(expText.match(/(\d+)/)?.[1] ?? NaN) || null;
  const salaryAside = factTexts.find((t) => /[$€₴]\s?\d/.test(t)) ?? null;
  const salaryHeader = txt($('header .fs-3 .text-success').first()) || null;
  const location = txt(aside.find('.location-text').first()) || null;
  const languages = facts.find('ul').find('strong').map((_, e) => txt(e)).get(); // nested list only
  const work_format = factTexts.find((t) => /віддален|офіс|гібрид|remote|office/i.test(t) && t !== location) ?? null;

  // Aside, last list: "Зайнятість: …", "Домен: …", company type(s).
  const extras = aside.children('ul').last().find('.col').map((_, e) => txt(e)).get().filter(Boolean);
  const employment = extras.find((t) => t.startsWith('Зайнятість:'))?.replace('Зайнятість:', '').trim() ?? null;
  const domain = extras.find((t) => t.startsWith('Домен:'))?.replace('Домен:', '').trim() ?? null;
  const office = extras.find((t) => t.startsWith('Офіс:'))?.replace('Офіс:', '').trim() ?? null;
  const test_task = extras.some((t) => /тестове завдання/i.test(t)) ? 1 : 0;
  const company_type = extras.filter((t) => !/^(Зайнятість|Домен|Офіс):|тестове завдання/i.test(t)).join('; ') || null;

  // Skills: plain comma list ("Необхідні навички") or rows with years ("Необхідний досвід з навичками").
  const skills = [], skills_years = {};
  $('h2').filter((_, h) => /^Необхідн/.test(txt(h))).each((_, h) => {
    const box = $(h).next('div');
    box.find('.detail-rows__line').each((_, r) => {
      const name = txt($(r).find('.detail-rows__name')), val = txt($(r).find('.detail-rows__value'));
      if (name) { skills.push(name); skills_years[name] = val || null; }
    });
    box.find('span').not('.detail-rows span').each((_, s) => {
      for (const n of txt(s).split(',').map((x) => x.trim()).filter(Boolean)) if (!skills.includes(n)) skills.push(n);
    });
  });

  const levelTip = $('header [title^="Рівень зарплати"]').first();
  const salary = parseSalary(salaryAside ?? salaryHeader);
  const date_published = uaDate(body.match(new RegExp(`Опубліковано ${UA_DATE.source}`)), fetchedAt);
  const date_updated = uaDate(body.match(new RegExp(`Оновлено ${UA_DATE.source}`)), fetchedAt);
  const date_estimated = estimateDate(id, anchors);

  const form = applyForm($);
  return {
    id, url, title, company, company_slug, category, category_parent: crumbs.length > 1 ? crumbs[0] : null,
    is_active: html.includes('Ця вакансія зараз неактивна') ? 0 : 1, from_archive: 0,
    date: date_published ?? date_estimated, date_published, date_updated, date_estimated,
    ld_date_posted: ld.datePosted?.slice(0, 10) ?? null, valid_through: ld.validThrough?.slice(0, 10) ?? null,
    salary_raw: [salaryHeader, salaryAside].filter(Boolean).join(' | ') || null,
    salary_min: salary.min, salary_max: salary.max, salary_currency: salary.cur,
    salary_usd_min: usd(salary.min, salary.cur), salary_usd_max: usd(salary.max, salary.cur),
    salary_level: levelTip.length ? txt(levelTip).length : null, // $..$$$$ relative to market, when no numbers given
    experience_years, experience_raw: expText, experience_strict: /виключно/i.test(expText ?? '') ? 1 : 0,
    work_format, location, office, languages, employment, domain, company_type, test_task,
    badges: $('header .badge').map((_, b) => txt(b)).get().filter((b) => b && b !== 'Неактивна'),
    recruiter_activity: body.match(/Активність рекрутера: (\S+)/)?.[1] ?? null,
    views: +(body.match(/(\d+) перегляд/)?.[1] ?? NaN) || null,
    applicants: +(body.match(/(\d+) відгук/)?.[1] ?? NaN) || null,
    apply_form: form.form, apply_url: form.url,
    skills, skills_years, description: blockText($('.job-post__description')),
  };
}
