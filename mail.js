// Correspondence pass: Gmail -> Journal (app.db) -> Notion «Листування». Own timer, independent of the vacancy pass.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { gmailClient } = await import('./gmail.js');
  const { runCli, DEFAULT_CMD } = await import('./llm.js');
  const { initDb } = await import('./live.js');
  const { pushCards, pushMessages, notionClient } = await import('./notion.js');
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, NOTION_TOKEN, NOTION_DATA_SOURCE_ID, NOTION_MESSAGES_DS_ID } = process.env;
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) { console.error('set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN'); process.exit(1); }
  const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
  // One pass at a time: a manual run alongside the timer once wrote every Notion row twice. A lock older than 30 min is a crashed pass.
  const { openSync, closeSync, statSync, unlinkSync } = await import('node:fs');
  const lockFile = new URL('.mail.lock', import.meta.url);
  try { if (Date.now() - statSync(lockFile).mtimeMs > 30 * 60e3) unlinkSync(lockFile); } catch { /* no lock */ }
  try { closeSync(openSync(lockFile, 'wx')); } catch { log('another mail pass is running, skipping'); process.exit(0); }
  process.on('exit', () => { try { unlinkSync(lockFile); } catch { /* already gone */ } });
  const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
  app.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
  initDb(app, new DatabaseSync(':memory:'));
  // Sorting a mail into 7 events is light work: LLM_CMD_MAIL may name a cheaper model than the Assessments use.
  const llmCmd = process.env.LLM_CMD_MAIL || process.env.LLM_CMD || DEFAULT_CMD;
  const gmail = gmailClient({ clientId: GMAIL_CLIENT_ID, clientSecret: GMAIL_CLIENT_SECRET, refreshToken: GMAIL_REFRESH_TOKEN });
  const llm = (p) => runCli(llmCmd, p);
  // Telegram alert when a channel fails 3 passes in a row (alerts.js); optional without a bot token.
  const { TELEGRAM_BOT_TOKEN: tgToken, OWNER_CHAT_ID: chat } = process.env;
  const { sendMessage, deleteMessage } = await import('./telegram.js');
  const notify = async (text) => (tgToken && chat ? sendMessage(tgToken, chat, text) : null);
  const remove = (messageId) => deleteMessage(tgToken, chat, messageId);
  const { record } = await import('./alerts.js');
  // fn -> stats; `bad(stats)` says whether the pass counts as failed. A throw always does.
  const step = async (channel, fn, bad = (st) => st?.failed > 0) => {
    let error = null;
    try {
      const out = await fn();
      log(`${channel}:`, out);
      if (bad(out)) error = out.error ?? 'pass reported failures';
    } catch (e) {
      error = e.message;
      log(`${channel} failed: ${e.message}`);
    }
    await record(app, channel, error, notify, remove);
  };
  await step('gmail', () => runMailPass({ app, gmail, llm, backfillDays: +(process.env.MAIL_BACKFILL_DAYS || 30), log }));
  const { DJINNI_EMAIL, DJINNI_PASSWORD } = process.env;
  if (DJINNI_EMAIL && DJINNI_PASSWORD) {
    const { readInbox } = await import('./djinni_inbox.js');
    await step('djinni', () => readInbox({ app, email: DJINNI_EMAIL, password: DJINNI_PASSWORD, ingestFn: (m) => ingest(app, m, { llm }), log }),
      (st) => st.failed > 0 && st.threads === 0); // a single bad thread is not a dead channel
  }
  if (NOTION_TOKEN && NOTION_DATA_SOURCE_ID && NOTION_MESSAGES_DS_ID) {
    const notion = notionClient(NOTION_TOKEN);
    const { applyStatuses } = await import('./status.js');
    await step('notion', async () => {
      const parts = [await pushCards(app, notion, NOTION_DATA_SOURCE_ID), await pushMessages(app, notion, NOTION_MESSAGES_DS_ID), await applyStatuses(app, notion, { ignoreDays: +(process.env.IGNORE_DAYS || 14) })];
      return { ...Object.fromEntries(parts.map((p, i) => [['cards', 'messages', 'status'][i], p])), failed: parts.reduce((n, p) => n + p.failed, 0), error: parts.find((p) => p.error)?.error };
    });
  }
}
