// Correspondence pass: Gmail -> Journal (app.db) -> Notion «Листування». Own timer, independent of the vacancy pass.
import { ingest, JOURNAL_DDL } from './journal.js';
import { shouldSkipMail, toMessage } from './gmail.js';
export { shouldSkipMail };

const cursorOf = (app) => +(app.prepare("SELECT v FROM mail_state WHERE k = 'gmail_after'").get()?.v ?? 0);
const setCursor = (app, sec) => app.prepare("INSERT OR REPLACE INTO mail_state VALUES ('gmail_after', ?)").run(String(sec));

// gmail: {listSince(sec) -> ids, get(id) -> Gmail message}. Messages go oldest first; the cursor stops before a failed one so it is retried next pass.
export async function runMailPass({ app, gmail, llm, backfillDays = 30, log = () => {} }) {
  app.exec(JOURNAL_DDL);
  const stats = { logged: 0, dropped: 0, duplicate: 0, skipped: 0, failed: 0 };
  const since = cursorOf(app) || Math.floor(Date.now() / 1000) - backfillDays * 86400;
  const msgs = [];
  for (const id of await gmail.listSince(since)) {
    if (app.prepare("SELECT 1 FROM seen WHERE channel = 'gmail' AND ext_id = ?").get(id)) { stats.duplicate++; continue; }
    const g = await gmail.get(id);
    const m = toMessage(g);
    if (!m || shouldSkipMail(m)) { stats.skipped++; continue; }
    msgs.push({ m, at: +g.internalDate });
  }
  msgs.sort((a, b) => a.at - b.at);
  let cursor = since;
  for (const { m, at } of msgs) {
    try {
      stats[await ingest(app, m, { llm })]++;
      cursor = Math.max(cursor, Math.floor(at / 1000));
    } catch (e) {
      stats.failed++; stats.error = e.message;
      log('mail failed:', m.id, e.message);
      return stats; // keep order: everything after this one waits for the next pass
    }
  }
  if (!stats.failed) cursor = Math.max(cursor, Math.floor(Date.now() / 1000) - 3600); // skipped/seen mail needs no rereading
  setCursor(app, cursor);
  return stats;
}
