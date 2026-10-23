// Correspondence pass: Gmail -> Journal (app.db) -> Notion «Листування». Own timer, independent of the vacancy pass.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { ingest, JOURNAL_DDL } from './journal.js';
import { toMessage } from './gmail.js';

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
    if (m) msgs.push({ m, at: +g.internalDate }); else stats.skipped++;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { gmailClient } = await import('./gmail.js');
  const { runCli, DEFAULT_CMD } = await import('./llm.js');
  const { initDb } = await import('./live.js');
  const { pushCards, pushMessages, notionClient } = await import('./notion.js');
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, NOTION_TOKEN, NOTION_DATA_SOURCE_ID, NOTION_MESSAGES_DS_ID } = process.env;
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) { console.error('set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN'); process.exit(1); }
  const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
  const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
  app.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
  initDb(app, new DatabaseSync(':memory:'));
  const llmCmd = process.env.LLM_CMD || DEFAULT_CMD;
  const gmail = gmailClient({ clientId: GMAIL_CLIENT_ID, clientSecret: GMAIL_CLIENT_SECRET, refreshToken: GMAIL_REFRESH_TOKEN });
  const llm = (p) => runCli(llmCmd, p);
  try {
    log('mail pass:', await runMailPass({ app, gmail, llm, backfillDays: +(process.env.MAIL_BACKFILL_DAYS || 30), log }));
  } catch (e) {
    log(`mail pass failed: ${e.message}`);
  }
  const { DJINNI_EMAIL, DJINNI_PASSWORD } = process.env;
  if (DJINNI_EMAIL && DJINNI_PASSWORD) {
    try {
      const { readInbox } = await import('./djinni_inbox.js');
      log('djinni inbox:', await readInbox({ app, email: DJINNI_EMAIL, password: DJINNI_PASSWORD, ingestFn: (m) => ingest(app, m, { llm }), log }));
    } catch (e) {
      log(`djinni inbox failed: ${e.message}`);
    }
  }
  if (NOTION_TOKEN && NOTION_DATA_SOURCE_ID && NOTION_MESSAGES_DS_ID) {
    const notion = notionClient(NOTION_TOKEN);
    log('notion cards:', await pushCards(app, notion, NOTION_DATA_SOURCE_ID)); // Messages relate to Card pages
    log('notion messages:', await pushMessages(app, notion, NOTION_MESSAGES_DS_ID));
    log('auto status:', await (await import('./status.js')).applyStatuses(app, notion));
  }
}
