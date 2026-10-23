// Auto Status (ADR 0004): the Journal sets a Card's Notion Status from what the latest incoming Messages say.
// The Owner's own edit always wins: when the page's Status is not the one the system last set, the Card is marked manual and never touched again.
export const STATUS_DDL = `CREATE TABLE IF NOT EXISTS auto_status (source TEXT NOT NULL, id INTEGER NOT NULL, status TEXT NOT NULL, PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS manual_status (source TEXT NOT NULL, id INTEGER NOT NULL, PRIMARY KEY (source, id)) WITHOUT ROWID`;

const BY_EVENT = { interview: 'Співбесіди', test_task: 'Співбесіди', offer: 'Офер', rejection: 'Відмова' };
const RANK = { Нова: 0, Подано: 1, Співбесіди: 2, Офер: 3 }; // Відмова and Відхилено are final: no rank
const text = (s) => ({ rich_text: [{ text: { content: s.slice(0, 2000) } }] });

// The latest incoming, not-low-confidence Message that decides a stage -> {status, reason}, or null.
export function decide(app, { source, id }) {
  const m = app.prepare(`SELECT event, confidence, subject FROM messages WHERE card_source = ? AND card_id = ? AND direction = 'in'
    AND confidence != 'low' AND event IN ('interview', 'test_task', 'offer', 'rejection') ORDER BY sent_at DESC LIMIT 1`).get(source, id);
  return m && { status: BY_EVENT[m.event], reason: `${m.event} (${m.confidence}): ${m.subject ?? ''}` };
}

// notion(method, path, body) -> json. Cards without a Notion page yet wait for a later pass.
export async function applyStatuses(app, notion) {
  app.exec(STATUS_DDL);
  const stats = { set: 0, manual: 0, failed: 0 };
  const cards = app.prepare('SELECT DISTINCT card_source source, card_id id FROM messages WHERE card_source IS NOT NULL').all();
  for (const key of cards) {
    const has = (t) => app.prepare(`SELECT 1 FROM ${t} WHERE source = ? AND id = ?`).get(key.source, key.id);
    if (has('manual_status')) continue;
    const page = app.prepare('SELECT page_id, status FROM notion_pages WHERE source = ? AND id = ?').get(key.source, key.id);
    const target = page && decide(app, key);
    if (!target) continue;
    const expected = app.prepare('SELECT status FROM auto_status WHERE source = ? AND id = ?').get(key.source, key.id)?.status ?? page.status;
    if (target.status === expected) continue;
    if (!(expected in RANK) || (target.status !== 'Відмова' && RANK[target.status] < RANK[expected])) continue; // never step back; final statuses stay
    try {
      const now = (await notion('GET', `pages/${page.page_id}`)).properties?.Status?.select?.name;
      if (now === target.status) { app.prepare('INSERT OR REPLACE INTO auto_status VALUES (?, ?, ?)').run(key.source, key.id, now); continue; } // a parallel pass already set it
      if (now !== expected) { app.prepare('INSERT OR IGNORE INTO manual_status VALUES (?, ?)').run(key.source, key.id); stats.manual++; continue; }
      await notion('PATCH', `pages/${page.page_id}`, { properties: { Status: { select: { name: target.status } }, 'Auto status': text(target.reason) } });
      app.prepare('INSERT OR REPLACE INTO auto_status VALUES (?, ?, ?)').run(key.source, key.id, target.status);
      stats.set++;
    } catch (e) {
      stats.failed++; stats.error = e.message;
    }
  }
  return stats;
}
