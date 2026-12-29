import { gmailClient } from '../src/correspondence/gmail.js';
import { runCli, DEFAULT_CMD } from '../src/card/llm.js';
import { initDb } from '../src/sources/live.js';
import { pushCards, pushMessages, notionClient } from '../src/applications/notion.js';
import { openSync, closeSync, statSync, unlinkSync } from 'node:fs';
import { sendMessage, deleteMessage } from '../src/chat/telegram.js';
import { record } from '../src/chat/alerts.js';
import { readInbox } from '../src/correspondence/djinni_inbox.js';
import { applyStatuses } from '../src/applications/status.js';
import { DatabaseSync } from 'node:sqlite';
import { ingest } from '../src/correspondence/journal.js';
import { runMailPass } from '../src/correspondence/mail.js';

const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, NOTION_TOKEN, NOTION_DATA_SOURCE_ID, NOTION_MESSAGES_DS_ID } = process.env;
if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) { console.error('set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN'); process.exit(1); }
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
// One pass at a time: a manual run alongside the timer once wrote every Notion row twice. A lock older than 30 min is a crashed pass.
const lockFile = new URL('../.mail.lock', import.meta.url);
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
const notify = async (text) => (tgToken && chat ? sendMessage(tgToken, chat, text) : null);
const remove = (messageId) => deleteMessage(tgToken, chat, messageId);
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
  await step('djinni', () => readInbox({ app, email: DJINNI_EMAIL, password: DJINNI_PASSWORD, ingestFn: (m) => ingest(app, m, { llm }), log }),
    (st) => st.failed > 0 && st.threads === 0); // a single bad thread is not a dead channel
}
if (NOTION_TOKEN && NOTION_DATA_SOURCE_ID && NOTION_MESSAGES_DS_ID) {
  const notion = notionClient(NOTION_TOKEN);
  await step('notion', async () => {
    const parts = [await pushCards(app, notion, NOTION_DATA_SOURCE_ID), await pushMessages(app, notion, NOTION_MESSAGES_DS_ID), await applyStatuses(app, notion, { ignoreDays: +(process.env.IGNORE_DAYS || 14) })];
    return { ...Object.fromEntries(parts.map((p, i) => [['cards', 'messages', 'status'][i], p])), failed: parts.reduce((n, p) => n + p.failed, 0), error: parts.find((p) => p.error)?.error };
  });
}
