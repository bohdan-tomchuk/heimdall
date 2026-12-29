// One-way push app.db -> Notion database (ADR 0003): one page per Card, upserted by (source, id).
// Status is pushed only when the bot-side status changed since the last push (Нова -> Подано / Відхилено),
// so the Owner's later stages set by hand in Notion (Співбесіди, Офер, Відмова) survive every other push.
import { createHash } from 'node:crypto';
import { latestDraft } from './applications.js';
import { STATUS_DDL } from './status.js';
import { CHAT_DDL } from '../chat/chat.js';

export const NOTION_DDL = `CREATE TABLE IF NOT EXISTS notion_pages (
  source TEXT NOT NULL, id INTEGER NOT NULL, page_id TEXT NOT NULL,
  status TEXT NOT NULL,  -- the Status this push last set
  hash TEXT NOT NULL,    -- of the other pushed fields; unchanged -> no request
  PRIMARY KEY (source, id)) WITHOUT ROWID`;

const text = (s) => ({ rich_text: s ? (s.match(/[\s\S]{1,2000}/g) ?? []).slice(0, 100).map((c) => ({ text: { content: c } })) : [] });
const select = (s) => ({ select: s ? { name: s } : null });

// Every real Card (message_id 0 = no Card was sent) with what the Notion row shows.
export function cardRows(app) {
  return app.prepare(`SELECT j.source, j.id, j.title, j.company, j.url, j.salary_raw, j.grade, j.date,
      a.final_text, d.reason, a.source IS NOT NULL applied, d.source IS NOT NULL dismissed
    FROM cards c JOIN jobs j ON j.source = c.source AND j.id = c.id
    LEFT JOIN applications a ON a.source = c.source AND a.id = c.id
    LEFT JOIN dismissals d ON d.source = c.source AND d.id = c.id
    WHERE c.message_id != 0`).all().map((r) => ({
    key: { source: r.source, id: r.id },
    status: r.applied ? 'Подано' : r.dismissed ? 'Відхилено' : 'Нова',
    props: {
      Name: { title: [{ text: { content: (r.title ?? '').slice(0, 2000) } }] },
      Employer: text(r.company),
      Source: select(r.source),
      URL: { url: r.url },
      Salary: text(r.salary_raw),
      Grade: select(r.grade),
      Date: { date: r.date ? { start: r.date.slice(0, 10) } : null },
      'Dismiss reason': text(r.reason),
      Draft: text(r.final_text ?? latestDraft(app, r)),
    },
  }));
}

export const NO_DECISION = 'без рішення';

// A Card that left the chat undecided (chat.js, 47 h) must not stay Нова forever: it becomes a skip with the reason «без рішення»,
// or an Application when a Message is already tied to it (the Owner applied but never pressed ✅).
// A Status the Owner changed by hand in Notion wins: the Card is marked manual, as in status.js.
export async function settleUndecided(app, notion) {
  app.exec(NOTION_DDL + ';' + STATUS_DDL + ';' + CHAT_DDL);
  const stats = { skipped: 0, applied: 0, manual: 0, failed: 0 };
  const none = (t) => `NOT EXISTS (SELECT 1 FROM ${t} x WHERE x.source = p.source AND x.id = p.id)`;
  const rows = app.prepare(`SELECT p.source, p.id, p.page_id FROM notion_pages p JOIN cards c ON c.source = p.source AND c.id = p.id
    WHERE p.status = 'Нова' AND ${['applications', 'dismissals', 'auto_status', 'manual_status'].map(none).join(' AND ')}
      AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.message_id = c.message_id)`).all();
  for (const { source, id, page_id } of rows) {
    try {
      const now = (await notion('GET', `pages/${page_id}`)).properties?.Status?.select?.name;
      const mail = app.prepare("SELECT min(sent_at) at FROM messages WHERE card_source = ? AND card_id = ? AND direction = 'in' AND event <> 'other'").get(source, id).at;
      if (now !== 'Нова') {
        app.prepare('INSERT OR IGNORE INTO manual_status VALUES (?, ?)').run(source, id);
        stats.manual++;
      } else if (mail) {
        app.prepare("INSERT OR IGNORE INTO applications VALUES (?, ?, 'подано', NULL, ?)").run(source, id, mail);
        stats.applied++;
      } else {
        app.prepare('INSERT OR IGNORE INTO dismissals VALUES (?, ?, ?, ?)').run(source, id, NO_DECISION, new Date().toISOString());
        stats.skipped++;
      }
    } catch (e) {
      stats.failed++; stats.error = e.message;
      break; // Notion is down: the next pass goes on from here
    }
  }
  return stats;
}

// notion(method, path, body) -> Promise<json>; throws on a non-ok reply. A failed row is retried next pass.
export async function pushCards(app, notion, dataSourceId) {
  app.exec(NOTION_DDL + ';' + STATUS_DDL);
  const stats = { created: 0, updated: 0, failed: 0 };
  for (const { key, status, props } of cardRows(app)) {
    const hash = createHash('sha1').update(JSON.stringify(props)).digest('hex');
    const prev = app.prepare('SELECT page_id, status, hash FROM notion_pages WHERE source = ? AND id = ?').get(key.source, key.id);
    if (prev && prev.status === status && prev.hash === hash) continue;
    // A Card whose Status the Journal or the Owner has taken over keeps it (ADR 0004).
    const owned = app.prepare('SELECT 1 FROM auto_status WHERE source = ? AND id = ? UNION SELECT 1 FROM manual_status WHERE source = ? AND id = ?').get(key.source, key.id, key.source, key.id);
    const properties = !owned && (!prev || prev.status !== status) ? { ...props, Status: select(status) } : props;
    try {
      const pageId = prev
        ? (await notion('PATCH', `pages/${prev.page_id}`, { properties }), prev.page_id)
        : (await notion('POST', 'pages', { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties })).id;
      app.prepare('INSERT OR REPLACE INTO notion_pages VALUES (?, ?, ?, ?, ?)').run(key.source, key.id, pageId, status, hash);
      stats[prev ? 'updated' : 'created']++;
    } catch (e) {
      stats.failed++;
      stats.error = e.message;
    }
  }
  return stats;
}

export function notionClient(token) {
  return async (method, path, body) => {
    await new Promise((r) => setTimeout(r, 350)); // Notion allows ~3 requests/s
    const res = await fetch(`https://api.notion.com/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2025-09-03', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`notion ${res.status}: ${j.message ?? 'no body'}`);
    return j;
  };
}

// Journal -> Notion «Листування»: one page per Message, created once (Messages never change). A Message with a Card waits for the Card's page, so push Cards first.
const MESSAGE_LABELS = { in: 'Вхідне', out: 'Вихідне' };
export async function pushMessages(app, notion, dataSourceId) {
  app.exec(NOTION_DDL);
  const stats = { created: 0, failed: 0 };
  const rows = app.prepare(`SELECT m.*, n.page_id card_page FROM messages m
    LEFT JOIN notion_pages n ON n.source = m.card_source AND n.id = m.card_id
    WHERE m.notion_page_id IS NULL AND (m.card_source IS NULL OR n.page_id IS NOT NULL) ORDER BY m.sent_at`).all();
  for (const m of rows) {
    const properties = {
      Name: { title: [{ text: { content: (m.subject || '(no subject)').slice(0, 2000) } }] },
      Date: { date: { start: m.sent_at } },
      Direction: select(MESSAGE_LABELS[m.direction]),
      Channel: select(m.channel),
      Counterpart: text(m.counterpart),
      Text: text(m.body),
      Link: { url: m.link },
      Event: select(m.event),
      Confidence: select(m.confidence),
      'Картка': { relation: m.card_page ? [{ id: m.card_page }] : [] },
    };
    try {
      const page = await notion('POST', 'pages', { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties });
      app.prepare('UPDATE messages SET notion_page_id = ? WHERE channel = ? AND ext_id = ?').run(page.id, m.channel, m.ext_id);
      stats.created++;
    } catch (e) {
      stats.failed++;
      stats.error = e.message;
    }
  }
  return stats;
}
