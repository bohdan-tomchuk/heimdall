// Long-lived bot (systemd service): long-polls getUpdates, only the owner is served, everyone else is ignored silently.
// 🔁 under a Card -> a new Draft as a separate message; a text reply to a Draft -> a new Draft that honours the comment.
// Assessments are never recalculated. Regenerated Drafts are stored with the model and the prompt version.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { redraft } from './llm.js';
import { companyInfo, COMPANY_DDL } from './company.js';
import { renderDraft } from './card.js';

export const REDRAFT_DDL = `CREATE TABLE IF NOT EXISTS redrafts (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL PRIMARY KEY,
  draft TEXT NOT NULL, comment TEXT, model TEXT, prompt_version TEXT NOT NULL, raw TEXT, created_at TEXT NOT NULL)`;

// The Draft text a message carries, for the Vacancy it belongs to: an original Draft (drafts + assessments) or a regenerated one.
function draftOf(app, messageId) {
  const re = app.prepare('SELECT source, id, draft FROM redrafts WHERE message_id = ?').get(messageId);
  if (re) return re;
  const d = app.prepare(`SELECT d.source, d.id, a.result FROM drafts d JOIN assessments a ON a.source = d.source AND a.id = d.id
    WHERE d.message_id = ?`).get(messageId);
  return d && { source: d.source, id: d.id, draft: JSON.parse(d.result).draft };
}

// deps: app, owner (chat id), send(text, extra) -> {message_id}, answer(callbackId), llm(prompt), model, cv, fetchText (optional), log.
export async function handleUpdate(update, { app, owner, send, answer, llm, model, cv = '', fetchText, log = () => {} }) {
  const cb = update.callback_query;
  const msg = update.message;
  const chat = cb ? cb.message?.chat?.id : msg?.chat?.id;
  const from = cb ? cb.from?.id : msg?.from?.id;
  if (String(chat) !== String(owner) || String(from) !== String(owner)) return false;

  let key, previous = '', comment = '';
  if (cb) {
    const m = /^rd:([a-z]+):(\d+)$/.exec(cb.data ?? '');
    if (!m) return false;
    key = { source: m[1], id: +m[2] };
    await answer(cb.id).catch(() => {});
  } else {
    const replyTo = msg?.reply_to_message?.message_id;
    if (!replyTo || !msg.text) return false;
    const d = draftOf(app, replyTo);
    if (!d) return false;
    key = { source: d.source, id: d.id };
    previous = d.draft;
    comment = msg.text.trim();
  }
  const j = app.prepare('SELECT * FROM jobs WHERE source = ? AND id = ?').get(key.source, key.id);
  if (!j) return false;
  try {
    const company = fetchText ? await companyInfo(j, { app, fetchText }) : '';
    const r = await redraft(j, { run: llm, model, cv, company, previous, comment });
    const sent = await send(renderDraft(r.draft));
    app.prepare('INSERT OR REPLACE INTO redrafts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key.source, key.id, sent.message_id, r.draft, comment || null, r.model ?? null, r.promptVersion, r.raw, new Date().toISOString());
  } catch (e) {
    log(`${key.source} ${key.id} redraft failed: ${e.message}`);
    await send('Не вдалося перегенерувати Чернетку, спробуй ще раз.').catch(() => {});
  }
  return true;
}

export async function poll({ getUpdates, handle, log, signal }) {
  let offset = 0;
  while (!signal?.aborted) {
    let updates;
    try {
      updates = await getUpdates(offset);
    } catch (e) {
      log(`getUpdates failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    for (const u of updates) {
      offset = u.update_id + 1;
      try { await handle(u); } catch (e) { log(`update ${u.update_id} failed: ${e.message}`); }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { sendMessage, answerCallbackQuery, getUpdates } = await import('./telegram.js');
  const { runCli, DEFAULT_CMD } = await import('./llm.js');
  const { HEADERS } = await import('./net.js');
  const { readFileSync } = await import('node:fs');
  const { TELEGRAM_BOT_TOKEN: token, OWNER_CHAT_ID: owner } = process.env;
  if (!token || !owner) { console.error('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID'); process.exit(1); }
  const cvFile = process.env.CV_FILE ?? 'cv/cv.json';
  let cv;
  try { cv = readFileSync(cvFile, 'utf8'); } catch { console.error(`CV not found at ${cvFile}`); process.exit(1); }
  const llmCmd = process.env.LLM_CMD || DEFAULT_CMD;
  const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
  const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
  app.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
  app.exec(REDRAFT_DDL + ';' + COMPANY_DDL);
  const deps = {
    app, owner, cv, log, model: llmCmd,
    send: (text, extra) => sendMessage(token, owner, text, extra),
    answer: (id) => answerCallbackQuery(token, id),
    llm: (prompt) => runCli(llmCmd, prompt),
    fetchText: async (url) => {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
  };
  log('bot started');
  await poll({ getUpdates: (offset) => getUpdates(token, offset), handle: (u) => handleUpdate(u, deps), log });
}
