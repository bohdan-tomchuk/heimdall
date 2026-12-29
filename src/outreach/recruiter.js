// LinkedIn recruiter finder: direct extraction from vacancy -> free/configured web search -> LLM top-3 ranking + short outreach draft.
import { readFileSync } from 'node:fs';
import * as cheerio from 'cheerio';
import { answerText, compactCv } from '../card/llm.js';

export const RECRUITER_PROMPT_VERSION = 'recruiter-v1';
export const RECRUITER_DDL = `CREATE TABLE IF NOT EXISTS recruiters (
  source TEXT NOT NULL,
  id INTEGER NOT NULL,
  message_id INTEGER,
  result TEXT,
  model TEXT,
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source, id)
) WITHOUT ROWID`;

const PROMPT = readFileSync(new URL('../../prompts/recruiter.md', import.meta.url), 'utf8');
const STYLE = readFileSync(new URL('../../prompts/style.md', import.meta.url), 'utf8');
const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CONFIDENCE = new Set(['direct', 'high', 'medium', 'low']);

// Normalize any linkedin.com/in/<slug> URL to a canonical form; returns null if not a personal LinkedIn profile.
export function normalizeLinkedInUrl(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/in\/([^/?#]+)/i);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]).replace(/\/+$/, '');
  if (!slug || slug.length < 2) return null;
  return `https://www.linkedin.com/in/${encodeURIComponent(slug).replace(/%2D/gi, '-')}`;
}

export function extractLinkedInUrls(text) {
  if (!text) return [];
  const matches = text.match(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[^\s)<>"']+/gi) ?? [];
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const clean = normalizeLinkedInUrl(m.replace(/[.,;:!?]+$/, ''));
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

export function directRecruiter(job) {
  const url = normalizeLinkedInUrl(job.recruiter_url) ?? extractLinkedInUrls(job.description)[0] ?? null;
  const name = job.recruiter_name?.trim() || null;
  if (!url && !name) return null;
  return { name, url };
}

export const cleanCompany = (company) => (company ?? '')
  .replace(/\s*\([^)]*\)\s*/g, ' ')
  .replace(/[,.]?\s*\b(inc|llc|ltd|corp|gmbh|limited|group|technologies|tech)\b\.?$/i, '')
  .replace(/\s+/g, ' ')
  .trim() || (company ?? '').trim();

const isUaFocused = (job) => job.source === 'djinni' || job.source === 'dou'
  || /ukrain|україн|kyiv|київ|lviv|львів/i.test(`${job.location ?? ''} ${job.office ?? ''}`);

export function buildQueries(job, direct = directRecruiter(job)) {
  const company = cleanCompany(job.company);
  if (!company && !direct?.name) return [];
  const queries = [];
  if (direct?.name && !direct?.url) {
    queries.push(`site:linkedin.com/in "${direct.name}"${company ? ` "${company}"` : ''}`);
  }
  if (company) {
    const ua = isUaFocused(job) ? ' Ukraine' : '';
    queries.push(`site:linkedin.com/in "${company}" ("Tech Recruiter" OR "Technical Recruiter" OR "IT Recruiter" OR "Talent Acquisition")${ua}`);
    queries.push(`site:linkedin.com/in "${company}" ("Recruiter" OR "Talent" OR "HR" OR "Engineering Manager" OR "CTO")`);
  }
  return queries;
}

export function fallbackSearchLinks(job, direct = directRecruiter(job)) {
  const company = cleanCompany(job.company);
  const qGoogle = direct?.name
    ? `site:linkedin.com/in "${direct.name}" ${company ? `"${company}"` : ''}`.trim()
    : `site:linkedin.com/in "${company}" ("Tech Recruiter" OR "Talent Acquisition" OR "IT Recruiter")${isUaFocused(job) ? ' Ukraine' : ''}`;
  const qLinkedIn = direct?.name
    ? `${direct.name} ${company}`.trim()
    : `${company} Tech Recruiter`;
  return {
    google: `https://www.google.com/search?q=${encodeURIComponent(qGoogle)}`,
    linkedin: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(qLinkedIn)}`,
  };
}

// --- Search providers ---

function unwrapDdgHref(href) {
  if (!href) return null;
  try {
    const u = new URL(href, 'https://duckduckgo.com');
    return u.searchParams.get('uddg') || href;
  } catch { return href; }
}

export function parseDdgHtml(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('.result').each((_, el) => {
    const a = $(el).find('a.result__a').first();
    const url = normalizeLinkedInUrl(unwrapDdgHref(a.attr('href')));
    if (!url) return;
    out.push({
      url,
      title: a.text().replace(/\s+/g, ' ').trim(),
      snippet: $(el).find('.result__snippet').text().replace(/\s+/g, ' ').trim(),
    });
  });
  return out;
}

function unwrapBingHref(href) {
  if (!href) return null;
  try {
    const u = new URL(href, 'https://www.bing.com').searchParams.get('u');
    if (u?.startsWith('a1')) return Buffer.from(u.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch { /* keep original */ }
  return href;
}

export function parseBingHtml(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('li.b_algo').each((_, el) => {
    const a = $(el).find('h2 a').first();
    const url = normalizeLinkedInUrl(unwrapBingHref(a.attr('href')));
    if (!url) return;
    out.push({
      url,
      title: a.text().replace(/\s+/g, ' ').trim(),
      snippet: $(el).find('.b_caption p').text().replace(/\s+/g, ' ').trim(),
    });
  });
  return out;
}

async function searchSerper(query, apiKey, fetchFn) {
  const r = await fetchFn('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: 10 }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Serper HTTP ${r.status}`);
  const data = await r.json();
  return (data.organic ?? []).map((x) => ({ url: normalizeLinkedInUrl(x.link), title: x.title ?? '', snippet: x.snippet ?? '' })).filter((x) => x.url);
}

async function searchBrave(query, apiKey, fetchFn) {
  const r = await fetchFn(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`, {
    headers: { 'X-Subscription-Token': apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Brave HTTP ${r.status}`);
  const data = await r.json();
  return (data.web?.results ?? []).map((x) => ({ url: normalizeLinkedInUrl(x.url), title: x.title ?? '', snippet: x.description ?? '' })).filter((x) => x.url);
}

async function searchSearxng(query, baseUrl, fetchFn) {
  const base = baseUrl.replace(/\/+$/, '');
  const r = await fetchFn(`${base}/search?format=json&q=${encodeURIComponent(query)}`, {
    headers: { Accept: 'application/json', 'User-Agent': UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`SearXNG HTTP ${r.status}`);
  const data = await r.json();
  return (data.results ?? []).map((x) => ({ url: normalizeLinkedInUrl(x.url), title: x.title ?? '', snippet: x.content ?? '' })).filter((x) => x.url);
}

async function searchDdg(query, fetchFn) {
  const r = await fetchFn('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Accept-Language': 'en-US,en;q=0.9' },
    body: new URLSearchParams({ q: query }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (r.status !== 200) throw new Error(`DDG HTTP ${r.status}`);
  return parseDdgHtml(await r.text());
}

async function searchBing(query, fetchFn) {
  const r = await fetchFn(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Bing HTTP ${r.status}`);
  return parseBingHtml(await r.text());
}

// Pluggable search chain: configured API/SearXNG first (if present in env), then free HTML search fallback (DDG -> Bing).
export async function searchLinkedInProfiles(queries, { env = process.env, fetchFn = fetch, log = () => {} } = {}) {
  const providers = [];
  if (env.SERPER_API_KEY) providers.push({ name: 'serper', fn: (q) => searchSerper(q, env.SERPER_API_KEY, fetchFn) });
  if (env.BRAVE_API_KEY) providers.push({ name: 'brave', fn: (q) => searchBrave(q, env.BRAVE_API_KEY, fetchFn) });
  if (env.SEARXNG_URL) providers.push({ name: 'searxng', fn: (q) => searchSearxng(q, env.SEARXNG_URL, fetchFn) });
  providers.push({ name: 'ddg', fn: (q) => searchDdg(q, fetchFn) });
  providers.push({ name: 'bing', fn: (q) => searchBing(q, fetchFn) });

  const seen = new Map();
  let providerUsed = null;
  for (const p of providers) {
    let anySuccess = false;
    for (const q of queries) {
      try {
        const rows = await p.fn(q);
        anySuccess = true;
        for (const r of rows) {
          const k = r.url.toLowerCase();
          if (!seen.has(k)) seen.set(k, r);
        }
        if (seen.size >= 8) break;
      } catch (e) {
        log(`recruiter search (${p.name}) failed: ${e.message}`);
        break; // provider blocked/errored: move to next provider
      }
    }
    if (seen.size > 0) { providerUsed = p.name; break; }
    if (anySuccess && (p.name === 'serper' || p.name === 'brave' || p.name === 'searxng')) {
      providerUsed = p.name;
      break;
    }
  }
  return { candidates: [...seen.values()].slice(0, 12), provider: providerUsed };
}

// Strict validation: every returned recruiter URL MUST exist in the allowed candidate set (never hallucinated).
export function validateRecruiterAnswer(rawText, allowedUrls) {
  let obj;
  try { obj = JSON.parse(String(rawText).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return { ok: false, reason: 'invalid JSON' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, reason: 'not an object' };
  const allowed = new Map([...allowedUrls].map((u) => [u.toLowerCase(), u]));
  const rawList = Array.isArray(obj.recruiters) ? obj.recruiters : [];
  const recruiters = [];
  const seen = new Set();
  for (const r of rawList) {
    if (!r || typeof r !== 'object') continue;
    const norm = normalizeLinkedInUrl(r.url);
    if (!norm || !allowed.has(norm.toLowerCase())) continue;
    if (seen.has(norm.toLowerCase())) continue;
    seen.add(norm.toLowerCase());
    recruiters.push({
      name: String(r.name ?? '').trim() || 'LinkedIn Profile',
      role: String(r.role ?? '').trim(),
      url: allowed.get(norm.toLowerCase()),
      confidence: CONFIDENCE.has(r.confidence) ? r.confidence : 'low',
      reason: String(r.reason ?? '').trim(),
    });
    if (recruiters.length >= 3) break;
  }
  const outreach = typeof obj.outreach === 'string' ? obj.outreach.trim() : '';
  const message = typeof obj.message === 'string' ? obj.message.trim() : ''; // only the cold-outreach prompt asks for it
  return { ok: true, value: { recruiters, outreach, ...(message ? { message } : {}) } };
}

// Main entry point: combines direct recruiter + web search + LLM ranking & outreach draft.
// `prompt` / `promptVersion` swap the ranking+outreach prompt (cold outreach without an open vacancy uses prompts/outreach.md).
export async function findRecruiters(job, { llm, model, cv = '', search = searchLinkedInProfiles, env = process.env, fetchFn = fetch, log = () => {}, prompt: template = PROMPT, promptVersion = RECRUITER_PROMPT_VERSION }) {
  const direct = directRecruiter(job);
  const queries = buildQueries(job, direct);
  const { candidates: searched, provider } = queries.length
    ? await search(queries, { env, fetchFn, log })
    : { candidates: [], provider: null };

  const candidates = [];
  const seen = new Set();
  if (direct?.url) {
    seen.add(direct.url.toLowerCase());
    candidates.push({
      url: direct.url,
      title: direct.name ? `${direct.name} (прямий рекрутер зі сторінки вакансії)` : 'Прямий рекрутер зі сторінки вакансії',
      snippet: `Вказано безпосередньо на сторінці вакансії ${job.company ?? ''}`.trim(),
    });
  }
  for (const c of searched) {
    const k = c.url.toLowerCase();
    if (!seen.has(k)) { seen.add(k); candidates.push(c); }
  }

  const allowedUrls = new Set(candidates.map((c) => c.url));
  const fallbackLinks = fallbackSearchLinks(job, direct);

  let ranked = { recruiters: [], outreach: '' };
  if (llm) {
    const candidatesBlock = candidates.length
      ? candidates.map((c, i) => `${i + 1}. ${c.title}\n   URL: ${c.url}\n   Snippet: ${c.snippet || '—'}`).join('\n')
      : '(профілі не знайдено)';
    const prompt = fill(template, {
      style: STYLE,
      title: job.title ?? '',
      company: job.company ?? 'Невідомо',
      location: job.location ?? 'Не вказано',
      direct: direct ? [direct.name, direct.url].filter(Boolean).join(' — ') : 'немає',
      description: String(job.description ?? '').slice(0, 2500),
      candidates: candidatesBlock,
      cv: compactCv(cv),
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await llm(prompt);
      const v = validateRecruiterAnswer(answerText(raw), allowedUrls);
      if (v.ok) { ranked = v.value; break; }
    }
  } else if (candidates.length) {
    ranked.recruiters = candidates.slice(0, 3).map((c, i) => ({
      name: c.title.split(/\s+[-–|]\s+/)[0] || 'LinkedIn Profile',
      role: c.title,
      url: c.url,
      confidence: i === 0 && direct?.url === c.url ? 'direct' : 'medium',
      reason: c.snippet.slice(0, 120),
    }));
  }

  return {
    recruiters: ranked.recruiters,
    outreach: ranked.outreach,
    ...(ranked.message ? { message: ranked.message } : {}),
    direct,
    fallbackLinks,
    provider,
    model: model ?? null,
    promptVersion,
  };
}

// --- DB cache helpers ---

export function getCachedRecruiters(app, { source, id }) {
  const row = app.prepare('SELECT * FROM recruiters WHERE source = ? AND id = ?').get(source, id);
  if (!row?.result) return null;
  try { return { ...JSON.parse(row.result), message_id: row.message_id, created_at: row.created_at }; } catch { return null; }
}

export function saveRecruiters(app, { source, id }, data, messageId = null) {
  app.prepare('INSERT OR REPLACE INTO recruiters VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(source, id, messageId, JSON.stringify(data), data.model ?? null, data.promptVersion ?? RECRUITER_PROMPT_VERSION, new Date().toISOString());
}

// --- Telegram HTML rendering ---

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const link = (url, label) => `<a href="${esc(url).replace(/"/g, '&quot;')}">${esc(label)}</a>`;
const CONF_BADGE = { direct: '🎯 прямий', high: '🟢 висока', medium: '🟡 середня', low: '⚪ наближений' };

export function renderRecruiters(job, data) {
  const lines = [`<b>🔍 Рекрутери · ${esc(job.company ?? 'Публікатор невідомий')}</b>`];
  if (data.recruiters?.length) {
    lines.push('');
    data.recruiters.forEach((r, i) => {
      const badge = CONF_BADGE[r.confidence] ?? CONF_BADGE.low;
      lines.push(`${i + 1}. ${link(r.url, r.name)} (${badge})`);
      if (r.role) lines.push(`   ${esc(r.role)}`);
      if (r.reason) lines.push(`   <i>${esc(r.reason)}</i>`);
    });
  } else {
    lines.push('\nАвтоматичний пошук не знайшов профілів у LinkedIn (можливо, пошуковик обмежив запит або профіль прихований).');
  }

  if (data.fallbackLinks) {
    lines.push('');
    lines.push(`Швидкий пошук вручну: ${link(data.fallbackLinks.linkedin, 'LinkedIn People')} · ${link(data.fallbackLinks.google, 'Google')}`);
  }

  if (data.outreach) {
    lines.push('');
    lines.push(`<b>Чернетка для LinkedIn</b>\n<pre>${esc(data.outreach)}</pre>`);
  }

  return lines.join('\n');
}

const cb = (kind, source, id) => { const d = `${kind}:${source}:${id}`; return Buffer.byteLength(d) > 64 ? `${kind}:#` : d; };
export const recruiterMarkup = (source, id, { busy } = {}) => ({
  reply_markup: { inline_keyboard: [[{ text: busy ? '⏳ Шукаю…' : '🔁 Оновити пошук', callback_data: cb('rr', source, id) }]] },
});
