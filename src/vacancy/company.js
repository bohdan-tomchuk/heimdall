// Short Publisher info for the Draft: the company page on the Source plus the company site when the page links to one.
// Cached in app.db per Publisher for 30 days; whatever is unreachable is simply left out and never blocks the Card.
import * as cheerio from 'cheerio';

export const COMPANY_DDL = `CREATE TABLE IF NOT EXISTS companies (
  source TEXT NOT NULL, slug TEXT NOT NULL, info TEXT NOT NULL, fetched_at TEXT NOT NULL,
  PRIMARY KEY (source, slug)) WITHOUT ROWID`;

export const COMPANY_TTL_MS = 30 * 86_400_000;
const PAGE_CHARS = 1200, SITE_CHARS = 1200;

const PAGES = {
  djinni: (slug) => `https://djinni.co/jobs/company-${slug}/`,
  dou: (slug) => `https://jobs.dou.ua/companies/${slug}/`,
};
const OWN_HOSTS = { djinni: /(^|\.)djinni\.co$/, dou: /(^|\.)dou\.ua$/ };
const SOCIAL = /(^|\.)(linkedin|facebook|twitter|x|instagram|youtube|t|telegram|github|glassdoor|clutch|google|apple|play\.google)\.(com|co|me|ua)$/;

export const companyPageUrl = (j) => (j.company_slug && PAGES[j.source] ? PAGES[j.source](encodeURIComponent(j.company_slug)) : null);

const clean = (s, n) => s.replace(/\s+/g, ' ').trim().slice(0, n);

export function pageText(html, n = PAGE_CHARS) {
  const $ = cheerio.load(html);
  const meta = $('meta[name="description"]').attr('content') ?? '';
  $('script, style, noscript, nav, header, footer, form').remove();
  const body = clean($('main').text() || $('body').text(), n);
  return clean(`${meta} ${body}`, n);
}

// First external (not the Source itself, not a social network) link on the company page.
export function findSite(html, source) {
  const $ = cheerio.load(html);
  for (const a of $('a[href^="http"]').get()) {
    const href = $(a).attr('href');
    try {
      const host = new URL(href).hostname;
      if (!OWN_HOSTS[source]?.test(host) && !SOCIAL.test(host)) return href;
    } catch { /* malformed href */ }
  }
  return null;
}

// -> info text ('' when nothing could be loaded). fetchText(url) -> html; a rejection means unreachable.
export async function companyInfo(j, { app, fetchText, now = Date.now() }) {
  app.exec(COMPANY_DDL);
  const url = companyPageUrl(j);
  if (!url) return '';
  const cached = app.prepare('SELECT info, fetched_at FROM companies WHERE source = ? AND slug = ?').get(j.source, j.company_slug);
  if (cached && now - Date.parse(cached.fetched_at) < COMPANY_TTL_MS) return cached.info;
  let html;
  try { html = await fetchText(url); } catch { return cached?.info ?? ''; } // not cached: the next Vacancy tries again
  const parts = [`Сторінка компанії: ${pageText(html)}`];
  const site = findSite(html, j.source);
  if (site) {
    try { parts.push(`Сайт компанії (${site}): ${pageText(await fetchText(site), SITE_CHARS)}`); } catch { /* site down: page info alone */ }
  }
  const info = parts.join('\n');
  app.prepare('INSERT OR REPLACE INTO companies VALUES (?, ?, ?, ?)').run(j.source, j.company_slug, info, new Date(now).toISOString());
  return info;
}
