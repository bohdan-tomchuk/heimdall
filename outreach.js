// Daily cold outreach (systemd timer): companies that once had a Segment Vacancy but have none open now get a LinkedIn
// recruiter found (recruiter.js: web search, never LinkedIn itself), a connection note and a first message for after the accept.
// The Owner sends by hand (LinkedIn bans automated invites): one Telegram message per recruiter, the buttons record what went
// out and pushOutreach mirrors it to Notion. Every press takes the message out of the chat; a bare invite comes back on each run,
// rendered from the stored row (no search, no LLM), until the Owner marks the message sent or drops the recruiter.
// Skipped for good: companies that rejected the Owner (a ⏭ / Відхилено is about one Vacancy, not the company, so it does
// not count), companies already applied to (a nudge there goes through the application channel), names in lists/no-outreach.txt.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { normCompany, loadList } from './facts.js';
import { trackMessage, clearThread } from './chat.js';
import { findRecruiters, saveRecruiters, RECRUITER_DDL } from './recruiter.js';

export const OUTREACH_VERSION = 'outreach-v2';
export const OUTREACH_DDL = `CREATE TABLE IF NOT EXISTS outreach (
  company TEXT PRIMARY KEY,  -- normCompany key
  source TEXT NOT NULL, id NOT NULL,  -- the company's latest Segment Vacancy, the recruiter search runs on it
  state TEXT NOT NULL,       -- none (no recruiter found) | queued | invited (bare invite, message waits for the accept) | noted (invite with the note) | messaged | skipped | dropped (never accepted)
  name TEXT, url TEXT, role TEXT, others TEXT, note TEXT, message TEXT,  -- the top recruiter; others = the runners-up, one per line
  message_id INTEGER, created_at TEXT NOT NULL, invited_at TEXT, messaged_at TEXT,
  notion_page_id TEXT, notion_hash TEXT) WITHOUT ROWID`;

const OPEN_DAYS = 30; // Djinni/DOU never re-check is_active: a Vacancy published within this window counts as open
const day = (d) => d.toISOString().slice(0, 10);

// -> [{ key, company, source, id, title, date }] newest first: one row per company, its latest Segment Vacancy.
export function candidates(app, { now = new Date(), blocked = new Set() } = {}) {
  const since = day(new Date(now - OPEN_DAYS * 86400_000));
  const keysOf = (sql) => new Set(app.prepare(sql).all().map((r) => normCompany(r.company)));
  const rejected = keysOf(`SELECT j.company FROM auto_status a JOIN jobs j USING (source, id) WHERE a.status = 'Відмова'
    UNION SELECT j.company FROM messages m JOIN jobs j ON j.source = m.card_source AND j.id = m.card_id WHERE m.event = 'rejection'`);
  const skip = new Set([...rejected,
    ...keysOf('SELECT j.company FROM applications a JOIN jobs j USING (source, id)'),
    ...app.prepare('SELECT company FROM outreach').all().map((r) => r.company)]);
  const isBlocked = (k) => [...blocked].some((b) => b && k.includes(b));

  const latest = new Map(), open = new Set();
  const rows = app.prepare(`SELECT source, id, company, title, date, is_active, closed_at FROM jobs
    WHERE in_export = 1 AND trim(coalesce(company, '')) <> '' ORDER BY coalesce(date, '') DESC`).all();
  for (const r of rows) {
    const k = normCompany(r.company);
    if (!k) continue;
    const isOpen = r.source === 'djinni' || r.source === 'dou' ? (r.date ?? '') >= since : r.is_active && r.closed_at == null;
    if (isOpen) open.add(k);
    if (!latest.has(k)) latest.set(k, { key: k, company: r.company, source: r.source, id: r.id, title: r.title, date: r.date });
  }
  return [...latest.values()].filter((c) => !open.has(c.key) && !skip.has(c.key) && !isBlocked(c.key));
}

// Buttons per state; callback `o<kind>:#`, the row is found by the pressed message.
const btn = (text, kind) => ({ text, callback_data: `o${kind}:#` });
export const outreachMarkup = (state) => ({
  reply_markup: { inline_keyboard: {
    queued: [[btn('✉️ Запит із запискою', 'n'), btn('🤝 Лише запит', 'i')], [btn('⏭ Пропустити', 'x')]],
    invited: [[btn('💬 Повідомлення надіслано', 'm')], [btn('⏳ Ще чекаю', 'w'), btn('🗑 Прибрати', 'd')]],
  }[state] },
});

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const link = (url, label) => `<a href="${esc(url).replace(/"/g, '&quot;')}">${esc(label)}</a>`;

export function renderOutreach(c, r, others, data) {
  return [
    `🤝 <b>${esc(c.company)}</b> · ${link(r.url, r.name)}`,
    r.role && esc(r.role),
    `Остання вакансія: ${esc(c.title ?? '')} (${c.date ?? 'дата невідома'}, ${c.source}), відкритих зараз немає.`,
    others.length && `Інші: ${others.map((o) => link(o.url, o.name)).join(', ')}`,
    data.outreach && `\n<b>Записка до запиту</b> (якщо ліміт записок ще є)\n<pre>${esc(data.outreach)}</pre>`,
    data.message && `<b>Повідомлення після прийняття</b>\n<pre>${esc(data.message)}</pre>`,
  ].filter(Boolean).join('\n');
}

// The daily reminder about a bare invite: accepted yet? `o` is an outreach row joined with its Vacancy's company name.
export function renderWaiting(o, now = new Date()) {
  const days = Math.floor((now - new Date(o.invited_at)) / 86400_000);
  return [
    `⏳ <b>${esc(o.company_name ?? o.company)}</b> · ${link(o.url, o.name)}`,
    o.role && esc(o.role),
    `Запит надіслано ${o.invited_at.slice(0, 10)}${days > 0 ? ` (${days} дн. тому)` : ''}. Прийнято?`,
    o.message && `\n<b>Повідомлення після прийняття</b>\n<pre>${esc(o.message)}</pre>`,
  ].filter(Boolean).join('\n');
}

const threadOf = (company) => `outreach:${company}`;

// Bot side: a press under an outreach message. -> true when the press was an outreach one.
const NEXT = { n: ['queued', 'noted'], i: ['queued', 'invited'], x: ['queued', 'skipped'], m: ['invited', 'messaged'], w: ['invited', 'invited'], d: ['invited', 'dropped'] };
export async function outreachAction(app, kind, messageId, { setMarkup, remove, sync = async () => {}, log = () => {} }) {
  const row = app.prepare('SELECT company, state FROM outreach WHERE message_id = ?').get(messageId);
  if (!row || !NEXT[kind] || NEXT[kind][0] !== row.state) return !!row;
  const state = NEXT[kind][1], now = new Date().toISOString();
  if (state !== row.state) app.prepare(`UPDATE outreach SET state = ?, invited_at = CASE WHEN ? IN ('noted', 'invited') THEN ? ELSE invited_at END,
    messaged_at = CASE WHEN ? = 'messaged' THEN ? ELSE messaged_at END WHERE company = ?`).run(state, state, now, state, now, row.company);
  const { refused } = await clearThread(app, threadOf(row.company), remove, { extraIds: [messageId], log });
  if (refused.includes(messageId)) await setMarkup(messageId, { reply_markup: { inline_keyboard: [] } }).catch((e) => log(`outreach buttons: ${e.message}`));
  // The batch header leaves with the last recruiter of the batch.
  if (!app.prepare("SELECT 1 FROM chat_messages WHERE thread LIKE 'outreach:%'").get()) await clearThread(app, 'outreach', remove, { log });
  if (state !== row.state) await sync();
  return true;
}

// app.db -> Notion «Рекрутери (LinkedIn)»: one page per queued recruiter, re-pushed when the bot-side state changed.
// The Owner's own Status in Notion (e.g. Відповів) stays until the next press on that recruiter.
const STATUS = { queued: 'Черга', invited: 'Чекає прийняття', noted: 'Записку надіслано', messaged: 'Повідомлення надіслано', skipped: 'Пропущено', dropped: 'Не прийнято' };
export async function pushOutreach(app, notion, dataSourceId) {
  const stats = { created: 0, updated: 0, failed: 0 };
  const text = (s) => ({ rich_text: s ? [{ text: { content: String(s).slice(0, 2000) } }] : [] });
  const date = (s) => ({ date: s ? { start: s.slice(0, 10) } : null });
  const rows = app.prepare(`SELECT o.*, j.company company_name, j.url job_url, j.date job_date FROM outreach o LEFT JOIN jobs j USING (source, id)
    WHERE o.state <> 'none' AND o.url IS NOT NULL`).all();
  for (const o of rows) {
    const properties = {
      Name: { title: [{ text: { content: o.name ?? '' } }] }, Company: text(o.company_name), Role: text(o.role),
      Profile: { url: o.url }, Status: { select: { name: STATUS[o.state] } }, Note: text(o.note), Message: text(o.message),
      Vacancy: { url: o.job_url ?? null }, 'Vacancy date': date(o.job_date), Invited: date(o.invited_at), Messaged: date(o.messaged_at),
      Others: text(o.others),
    };
    const hash = createHash('sha1').update(JSON.stringify(properties)).digest('hex');
    if (hash === o.notion_hash) continue;
    try {
      const pageId = o.notion_page_id
        ? (await notion('PATCH', `pages/${o.notion_page_id}`, { properties }), o.notion_page_id)
        : (await notion('POST', 'pages', { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties })).id;
      app.prepare('UPDATE outreach SET notion_page_id = ?, notion_hash = ? WHERE company = ?').run(pageId, hash, o.company);
      stats[o.notion_page_id ? 'updated' : 'created']++;
    } catch (e) {
      stats.failed++;
      stats.error = e.message;
    }
  }
  return stats;
}

// Employers of Notion Cards the Owner marked Відмова by hand (that status never reaches app.db).
export async function notionBlocked(notion, dataSourceId) {
  const out = new Set();
  let cursor;
  do {
    const r = await notion('POST', `data_sources/${dataSourceId}/query`, {
      filter: { property: 'Status', select: { equals: 'Відмова' } },
      page_size: 100, ...(cursor ? { start_cursor: cursor } : {}),
    });
    for (const p of r.results ?? []) {
      const name = (p.properties?.Employer?.rich_text ?? []).map((t) => t.plain_text ?? '').join('');
      if (normCompany(name)) out.add(normCompany(name));
    }
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return out;
}

// Bare invites come back once per run, each replacing its previous message. -> how many were sent
export async function remindInvited(app, { send, remove, log = () => {}, now = new Date() }) {
  const rows = app.prepare(`SELECT o.*, j.company company_name FROM outreach o LEFT JOIN jobs j USING (source, id)
    WHERE o.state = 'invited' AND o.url IS NOT NULL ORDER BY o.invited_at`).all();
  let sentCount = 0;
  for (const o of rows) {
    try {
      const sent = await send(renderWaiting(o, now), outreachMarkup('invited'));
      app.prepare('UPDATE outreach SET message_id = ? WHERE company = ?').run(sent.message_id, o.company);
      await clearThread(app, threadOf(o.company), remove, { extraIds: o.message_id ? [o.message_id] : [], log });
      trackMessage(app, sent.message_id, threadOf(o.company));
      sentCount++;
    } catch (e) {
      log(`outreach reminder ${o.company}: ${e.message}`); // the next run sends it again
    }
  }
  return sentCount;
}

// One daily batch: up to `daily` companies with a recruiter found; tries at most `daily * 3` companies per run.
export async function runOutreach(app, { daily = 10, blocked, send, llm, model, cv, prompt, search, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pauseMs = 5000, log = () => {}, now = new Date() }) {
  const list = candidates(app, { now, blocked }).slice(0, daily * 3);
  const mark = (c, state) => app.prepare('INSERT OR REPLACE INTO outreach (company, source, id, state, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(c.key, c.source, c.id, state, new Date().toISOString());
  let found = 0, tried = 0, failedInRow = 0;
  for (const c of list) {
    if (found >= daily) break;
    if (failedInRow >= 3) { log('outreach: 3 failures in a row, stopping (each try spends search credits)'); break; }
    tried++;
    const job = app.prepare('SELECT * FROM jobs WHERE source = ? AND id = ?').get(c.source, c.id);
    let data;
    try {
      data = await findRecruiters(job, { llm, model, cv, prompt, promptVersion: OUTREACH_VERSION, ...(search ? { search } : {}), log });
    } catch (e) {
      log(`outreach ${c.company}: ${e.message}`); // left unmarked: retried on the next run
      failedInRow++;
      continue;
    }
    failedInRow = 0;
    if (!data.recruiters.length) { mark(c, 'none'); log(`outreach ${c.company}: no recruiter`); await sleep(pauseMs); continue; }
    if (found === 0) {
      const header = await send(`🤝 <b>Рекрутери на сьогодні</b>\nЗапит на контакт у LinkedIn вручну, до 15 на день. Ліміт записок скінчився: шли запит без записки, а повідомлення після прийняття.`);
      trackMessage(app, header?.message_id, 'outreach');
    }
    const [r, ...others] = data.recruiters;
    const sent = await send(renderOutreach(c, r, others, data), outreachMarkup('queued'));
    saveRecruiters(app, c, data, sent.message_id);
    mark(c, 'queued');
    trackMessage(app, sent.message_id, threadOf(c.key));
    app.prepare('UPDATE outreach SET name = ?, url = ?, role = ?, others = ?, note = ?, message = ?, message_id = ? WHERE company = ?')
      .run(r.name, r.url, r.role || null, others.map((o) => `${o.name} ${o.url}`).join('\n') || null, data.outreach || null, data.message || null, sent.message_id, c.key);
    found++;
    await sleep(pauseMs);
  }
  return { tried, found };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { sendMessage, deleteMessage } = await import('./telegram.js');
  const { runCli, DEFAULT_CMD } = await import('./llm.js');
  const { TELEGRAM_BOT_TOKEN: token, OWNER_CHAT_ID: chat } = process.env;
  if (!token || !chat) { console.error('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID'); process.exit(1); }
  const cv = readFileSync(process.env.CV_FILE ?? 'cv/cv.json', 'utf8');
  const cmd = process.env.LLM_CMD_RECRUITER || process.env.LLM_CMD || DEFAULT_CMD;
  const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
  const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
  app.exec('PRAGMA busy_timeout = 10000');
  app.exec(OUTREACH_DDL + ';' + RECRUITER_DDL);
  const send = (text, extra) => sendMessage(token, chat, text, extra);
  log('outreach reminders:', await remindInvited(app, { send, remove: (messageId) => deleteMessage(token, chat, messageId), log }));
  const blocked = loadList(process.env.NO_OUTREACH_LIST ?? 'lists/no-outreach.txt');
  const { NOTION_TOKEN, NOTION_DATA_SOURCE_ID } = process.env;
  if (NOTION_TOKEN && NOTION_DATA_SOURCE_ID) {
    const { notionClient } = await import('./notion.js');
    // Without the Notion list a company that rejected the Owner could get outreach: stop rather than guess.
    for (const k of await notionBlocked(notionClient(NOTION_TOKEN), NOTION_DATA_SOURCE_ID)) blocked.add(k);
  }
  const r = await runOutreach(app, {
    daily: +(process.env.OUTREACH_DAILY || 10),
    blocked,
    send,
    llm: (p) => runCli(cmd, p), model: cmd, cv,
    prompt: readFileSync(new URL('./prompts/outreach.md', import.meta.url), 'utf8'),
    log,
  });
  log(`outreach: tried ${r.tried}, sent ${r.found}`);
  if (NOTION_TOKEN && process.env.NOTION_OUTREACH_DS_ID) {
    const { notionClient } = await import('./notion.js');
    log('notion:', await pushOutreach(app, notionClient(NOTION_TOKEN), process.env.NOTION_OUTREACH_DS_ID));
  }
}
