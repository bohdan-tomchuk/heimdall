// Djinni inbox reader: threads of /my/inbox/ (+ archive) -> Journal Messages. The Vacancy id sits in the thread's job link, so the Card is exact.
import * as cheerio from 'cheerio';
import { sessionFor } from './djinni_session.js';

const BASE = 'https://djinni.co';
const MONTHS = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];

// «21 жов 2026 10:49» (Kyiv wall time) -> ISO UTC. Tries both Kyiv offsets, keeps the one that reads back as the same wall time.
export function kyivToIso(s) {
  const m = /(\d{1,2})\s+(\S+?)\.?\s+(\d{4})\s+(\d{1,2}):(\d{2})/.exec(s ?? '');
  const mon = m && MONTHS.indexOf(m[2].slice(0, 3));
  if (!m || mon < 0) return null;
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' });
  const want = `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')} ${m[4].padStart(2, '0')}:${m[5]}`;
  for (const off of [2, 3]) {
    const t = new Date(Date.UTC(+m[3], mon, +m[1], +m[4] - off, +m[5]));
    if (fmt.format(t) === want) return t.toISOString();
  }
  return null;
}

export const parseInbox = (html) => cheerio.load(html)('#inbox_list .proposal[data-id]').map((_, e) => +e.attribs['data-id']).get();

// -> {vacancyId, title, company, messages: [{id, author, sentAt, body, applied}]}; messages without text are skipped.
export function parseThread(html) {
  const $ = cheerio.load(html);
  const job = $('a[href*="/jobs/"][href*="thread="]').first();
  const messages = $('.thread-message').map((_, e) => {
    const m = $(e);
    const body = m.find('.thread-message-body').first().children('div').first().clone();
    body.find('br').replaceWith('\n');
    return {
      id: /msg_(\d+)/.exec(e.attribs.id ?? '')?.[1],
      author: m.find('.font-weight-500.ms-2').first().text().trim(),
      sentAt: kyivToIso(m.find('small[title]').first().attr('title')),
      body: body.text().replace(/\n{3,}/g, '\n\n').trim(),
      applied: /Ви відгукнулись/.test(m.find('.msg-alert').text()),
    };
  }).get().filter((m) => m.id && m.body && m.sentAt);
  return {
    vacancyId: +(/\/jobs\/(\d+)-/.exec(job.attr('href') ?? '')?.[1] ?? 0) || null,
    title: job.text().trim(),
    company: $('title').text().split('—')[0].trim(),
    messages,
  };
}

// Journal Messages of one thread. The Owner is the author of the «Ви відгукнулись» message (name remembered in `ownerName`).
export function threadMessages(threadId, t, ownerName) {
  const owner = ownerName ?? t.messages.find((m) => m.applied)?.author ?? null;
  return {
    owner,
    messages: t.messages.map((m) => ({
      channel: 'djinni', id: m.id, threadId: String(threadId), direction: m.author === owner ? 'out' : 'in',
      counterpart: m.author === owner ? t.company : `${t.company} · ${m.author}`, subject: t.title, body: m.body, sentAt: m.sentAt,
      link: `${BASE}/my/inbox/${threadId}/`, card: t.vacancyId ? { source: 'djinni', id: t.vacancyId } : null, jobRelated: true,
    })),
  };
}

// deps: fetchFn, sleep(ms). Active threads every pass; archived ones only the first time (ponytail: no change detection, one request per thread).
export async function readInbox({ app, email, password, ingestFn, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {}, maxThreads = 60 }) {
  const state = (k, v) => v === undefined
    ? app.prepare('SELECT v FROM mail_state WHERE k = ?').get(k)?.v ?? null
    : app.prepare('INSERT OR REPLACE INTO mail_state VALUES (?, ?)').run(k, v);
  const cookie = await sessionFor({ email, password, fetchFn, store: { get: () => state('djinni_cookie'), set: (c) => state('djinni_cookie', c) } });
  const page = async (path) => {
    await sleep(1000);
    const res = await fetchFn(BASE + path, { redirect: 'manual', headers: { Cookie: cookie, 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30_000) });
    if (res.status !== 200) throw new Error(`djinni ${path} HTTP ${res.status}`);
    return res.text();
  };
  const stats = { threads: 0, failed: 0 };
  const archived = (await page('/my/inbox?bucket=archive').then(parseInbox, () => [])).filter((id) => !state(`djinni_thread_${id}`));
  const ids = [...new Set([...parseInbox(await page('/my/inbox/')), ...archived])].slice(0, maxThreads);
  for (const id of ids) {
    try {
      const t = parseThread(await page(`/my/inbox/${id}/`));
      const { owner, messages } = threadMessages(id, t, state('djinni_owner'));
      if (owner) state('djinni_owner', owner);
      for (const m of messages) await ingestFn(m);
      state(`djinni_thread_${id}`, '1');
      stats.threads++;
    } catch (e) {
      stats.failed++; stats.error = e.message; log('djinni thread failed:', id, e.message);
    }
  }
  return stats;
}
