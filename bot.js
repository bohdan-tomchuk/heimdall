// Long-lived bot (systemd service): long-polls getUpdates, only the owner is served, everyone else is ignored silently.
// 🔁 under a Card -> a new Draft as a separate message; a text reply to a Card or a Draft -> a new Draft that honours the comment.
// ✅ / 🙈 buttons: Application and dismissal. Assessments are never recalculated. Regenerated Drafts are stored with the model and the prompt version.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { redraft } from './llm.js';
import { companyInfo, COMPANY_DDL } from './company.js';
import { renderDraft, reasonMarkup } from './card.js';
import { APPLICATION_DDL, REASONS, apply, dismiss, styleSamples, rememberFinalPrompt, finalPromptOf, saveFinalText } from './applications.js';

export const STATE_DDL = 'CREATE TABLE IF NOT EXISTS bot_state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID';

export const REDRAFT_DDL = `CREATE TABLE IF NOT EXISTS redrafts (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL PRIMARY KEY,
  draft TEXT NOT NULL, comment TEXT, model TEXT, prompt_version TEXT NOT NULL, raw TEXT, created_at TEXT NOT NULL)`;

// The Draft text a message carries, for the Vacancy it belongs to: a regenerated Draft, or the original one in a Card
// (or in an old Draft message from before the Draft moved into the Card).
function draftOf(app, messageId) {
  const re = app.prepare('SELECT source, id, draft FROM redrafts WHERE message_id = ?').get(messageId);
  if (re) return re;
  const d = app.prepare(`SELECT m.source, m.id, a.result FROM (SELECT source, id, message_id FROM cards UNION ALL SELECT source, id, message_id FROM drafts) m
    JOIN assessments a ON a.source = m.source AND a.id = m.id WHERE m.message_id = ? AND a.result IS NOT NULL`).get(messageId);
  const draft = d && JSON.parse(d.result).draft;
  return draft ? { source: d.source, id: d.id, draft } : null;
}

// The Draft the Owner most likely sent: the latest regenerated one, else the original.
function latestDraft(app, { source, id }) {
  const re = app.prepare('SELECT draft FROM redrafts WHERE source = ? AND id = ? ORDER BY created_at DESC LIMIT 1').get(source, id);
  if (re) return re.draft;
  const a = app.prepare('SELECT result FROM assessments WHERE source = ? AND id = ? AND result IS NOT NULL').get(source, id);
  return (a && JSON.parse(a.result).draft) || null;
}

// ✅ -> an Application (once) and an offer to forward the final text; 🙈 -> a dismissal and an offer to pick a reason.
async function cardAction(kind, key, reason, { app, send }) {
  if (kind === 'ap') {
    const draft = latestDraft(app, key);
    if (!apply(app, key, draft)) return;
    const sent = await send(draft
      ? 'Заявку створено ✅ Останню Чернетку збережено як фінальний текст. Якщо відправив інший, відповідай на це повідомлення ним.'
      : 'Заявку створено ✅ За бажанням відповідай на це повідомлення фінальним текстом, який відправив: він стане зразком стилю.');
    rememberFinalPrompt(app, sent.message_id, key);
  } else if (kind === 'ni') {
    dismiss(app, key);
    await send('Причина?', reasonMarkup(key.source, key.id, REASONS));
  } else if (REASONS[reason]) {
    dismiss(app, key, reason);
  }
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
    const m = /^(rd|ap|ni|nr):([a-z]+):(\d+)(?::([a-z]+))?$/.exec(cb.data ?? '');
    if (!m) return false;
    const [, kind, source, id, reason] = m;
    key = { source, id: +id };
    await answer(cb.id).catch(() => {});
    if (kind !== 'rd') {
      if (!app.prepare('SELECT 1 FROM jobs WHERE source = ? AND id = ?').get(key.source, key.id)) return false;
      try {
        await cardAction(kind, key, reason, { app, send });
      } catch (e) {
        log(`${key.source} ${key.id} ${kind} failed: ${e.message}`);
      }
      return true;
    }
  } else {
    const replyTo = msg?.reply_to_message?.message_id;
    if (!replyTo || !msg.text) return false;
    const fp = finalPromptOf(app, replyTo);
    if (fp) {
      saveFinalText(app, fp, msg.text.trim());
      await send('Збережено як зразок стилю.').catch(() => {});
      return true;
    }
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
    const r = await redraft(j, { run: llm, model, cv, company, samples: styleSamples(app), previous, comment });
    const sent = await send(renderDraft(r.draft));
    app.prepare('INSERT OR REPLACE INTO redrafts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key.source, key.id, sent.message_id, r.draft, comment || null, r.model ?? null, r.promptVersion, r.raw, new Date().toISOString());
  } catch (e) {
    log(`${key.source} ${key.id} redraft failed: ${e.message}`);
    await send('Не вдалося перегенерувати Чернетку, спробуй ще раз.').catch(() => {});
  }
  return true;
}

// `offset` + `saveOffset` let a restart resume where it stopped: Telegram redelivers every update it was not told to skip.
export async function poll({ getUpdates, handle, log, signal, offset = 0, saveOffset = () => {} }) {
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
      saveOffset(offset);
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
  app.exec(STATE_DDL + ';' + REDRAFT_DDL + ';' + COMPANY_DDL + ';' + APPLICATION_DDL);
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
  const saved = app.prepare("SELECT v FROM bot_state WHERE k = 'offset'").get();
  await poll({
    getUpdates: (offset) => getUpdates(token, offset), handle: (u) => handleUpdate(u, deps), log,
    offset: saved ? +saved.v : 0,
    saveOffset: (o) => app.prepare("INSERT OR REPLACE INTO bot_state VALUES ('offset', ?)").run(String(o)),
  });
}
