import { gmailClient } from '../src/correspondence/gmail.js';
import { initDb } from '../src/sources/live.js';
import { pushCards, pushMessages } from '../src/applications/notion.js';
import { openSync, closeSync, statSync, unlinkSync } from 'node:fs';
import { record } from '../src/chat/alerts.js';
import { readInbox } from '../src/correspondence/djinni_inbox.js';
import { applyStatuses } from '../src/applications/status.js';
import { ingest } from '../src/correspondence/journal.js';
import { runMailPass } from '../src/correspondence/mail.js';
import { readConfig } from '../src/config.js';
import { log, fail, openDb, llmFor, telegramClient, notionFor } from '../src/runtime.js';

const config = readConfig();
const { clientId, clientSecret, refreshToken } = config.gmail;
if (!clientId || !clientSecret || !refreshToken) fail('set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN');
// One pass at a time: a manual run alongside the timer once wrote every Notion row twice. A lock older than 30 min is a crashed pass.
const lockFile = new URL('../.mail.lock', import.meta.url);
try { if (Date.now() - statSync(lockFile).mtimeMs > 30 * 60e3) unlinkSync(lockFile); } catch { /* no lock */ }
try { closeSync(openSync(lockFile, 'wx')); } catch { log('another mail pass is running, skipping'); process.exit(0); }
process.on('exit', () => { try { unlinkSync(lockFile); } catch { /* already gone */ } });
const app = openDb(config.appDb);
initDb(app, openDb(':memory:'));
const gmail = gmailClient(config.gmail);
// Sorting a mail into 7 events is light work: LLM_CMD_MAIL may name a cheaper model than the Assessments use.
const llm = llmFor(config, 'mail').run;
// Telegram alert when a channel fails 3 passes in a row (alerts.js); optional without a bot token.
const telegram = telegramClient(config);
const notify = async (text) => (telegram ? telegram.send(text) : null);
const remove = (messageId) => telegram.remove(messageId); // without a bot it throws, so the alert stays queued for deletion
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
await step('gmail', () => runMailPass({ app, gmail, llm, backfillDays: config.mailBackfillDays, log }));
const { email, password } = config.djinni;
if (email && password) {
  await step('djinni', () => readInbox({ app, email, password, ingestFn: (m) => ingest(app, m, { llm }), log }),
    (st) => st.failed > 0 && st.threads === 0); // a single bad thread is not a dead channel
}
const notion = notionFor(config, 'cards', 'messages');
if (notion) {
  await step('notion', async () => {
    const parts = [await pushCards(app, notion, config.notion.cards), await pushMessages(app, notion, config.notion.messages), await applyStatuses(app, notion, { ignoreDays: config.ignoreDays })];
    return { ...Object.fromEntries(parts.map((p, i) => [['cards', 'messages', 'status'][i], p])), failed: parts.reduce((n, p) => n + p.failed, 0), error: parts.find((p) => p.error)?.error };
  });
}
