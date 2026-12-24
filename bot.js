// Long-lived bot (systemd service): long-polls getUpdates, only the owner is served, everyone else is ignored silently.
// 🔁 under a Card -> a new Draft in the same Card (the button shows ⏳ meanwhile).
// ✅ -> an Application, ⏭ -> a dismissal without a reason, a text reply to the Card -> a dismissal with that text as the reason.
// A decided Vacancy leaves the chat at once with all its messages; ignored messages go at 47 h (chat.js).
// Assessments are never recalculated. Regenerated Drafts are stored with the model and the prompt version.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { redraft } from './llm.js';
import { companyInfo, COMPANY_DDL } from './company.js';
import { renderDraft, cardMarkup, cardText } from './card.js';
import { APPLICATION_DDL, REDRAFT_DDL, apply, dismiss, cardState, latestDraft, styleSamples, saveReason } from './applications.js';
import { trackMessage, clearThread, sweep, vacancyThread } from './chat.js';
import { OUTREACH_DDL, outreachAction, pushOutreach } from './outreach.js';
import { RECRUITER_DDL, findRecruiters, getCachedRecruiters, saveRecruiters, renderRecruiters, recruiterMarkup } from './recruiter.js';

export const STATE_DDL = 'CREATE TABLE IF NOT EXISTS bot_state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID';

export { REDRAFT_DDL };

// deps: app, owner (chat id), send(text, extra) -> {message_id}, edit(messageId, text, extra), setMarkup(messageId, extra), answer(callbackId), remove(messageId) -> bool (chat.js),
//       lists (for the Card text), llm(prompt), model, recruiterLlm(prompt) (optional, defaults to llm), recruiterModel (optional, defaults to model), cv, fetchText (optional), searchRecruiters (optional), log.
export async function handleUpdate(update, { app, owner, send: post, edit, setMarkup, answer, remove, lists = {}, llm, model, recruiterLlm = llm, recruiterModel = model, cv = '', fetchText, searchRecruiters, syncOutreach = async () => {}, log = () => {} }) {
  const cb = update.callback_query;
  const msg = update.message;
  const chat = cb ? cb.message?.chat?.id : msg?.chat?.id;
  const from = cb ? cb.from?.id : msg?.from?.id;
  if (String(chat) !== String(owner) || String(from) !== String(owner)) return false;

  // The Card's message, when it has one: its buttons and text are the feedback for the Owner's presses.
  const cardMessage = ({ source, id }) => app.prepare('SELECT message_id FROM cards WHERE source = ? AND id = ?').get(source, id)?.message_id || 0;
  const showMarkup = async (key, opts = {}) => {
    const mid = cardMessage(key);
    const flags = typeof opts === 'boolean' ? { busy: opts } : opts;
    if (mid) await setMarkup(mid, cardMarkup(key.source, key.id, { ...cardState(app, key), ...flags })).catch((e) => log(`${key.source} ${key.id} buttons failed: ${e.message}`));
  };

  let key;
  // Everything about a Vacancy goes into its thread, so one clear takes it all out of the chat.
  const send = async (text, extra) => { const sent = await post(text, extra); trackMessage(app, sent?.message_id, vacancyThread(key)); return sent; };
  const finish = async () => {
    const card = cardMessage(key);
    const { refused } = await clearThread(app, vacancyThread(key), remove, { extraIds: card ? [card] : [], log });
    if (refused.includes(card)) await showMarkup(key); // over 48 h old: Telegram keeps it, the buttons show the decision
  };
  if (cb) {
    const o = /^o([nixmwd]):#$/.exec(cb.data ?? ''); // outreach.js batch: invite with note / bare invite / skipped / messaged / still waiting / dropped
    if (o) {
      await answer(cb.id).catch(() => {});
      app.exec(OUTREACH_DDL);
      // A failed Notion push is retried by the next press or the daily outreach run.
      return outreachAction(app, o[1], cb.message?.message_id, { setMarkup, remove, log, sync: () => syncOutreach().catch((e) => log(`outreach notion: ${e.message}`)) });
    }
    const m = /^(rd|ap|ni|rc|rr):(?:([a-z]+):([\w./-]+)|#)$/.exec(cb.data ?? ''); // board sources (Ashby, Lever, Himalayas) have text ids, Himalayas with slashes; `kind:#` = key too long for Telegram, found by the pressed message
    if (!m) return false;
    const [, kind, source, id] = m;
    if (source) key = { source, id: /^\d+$/.test(id) ? +id : id };
    else {
      const table = kind === 'rr' ? 'recruiters' : 'cards';
      key = app.prepare(`SELECT source, id FROM ${table} WHERE message_id = ?`).get(cb.message?.message_id);
      if (!key) { await answer(cb.id).catch(() => {}); return false; }
    }
    await answer(cb.id).catch(() => {});
    if (kind === 'ap' || kind === 'ni') {
      if (!app.prepare('SELECT 1 FROM jobs WHERE source = ? AND id = ?').get(key.source, key.id)) return false;
      try {
        if (kind === 'ap') apply(app, key, latestDraft(app, key));
        else dismiss(app, key);
        await finish();
      } catch (e) {
        log(`${key.source} ${key.id} ${kind} failed: ${e.message}`);
      }
      return true;
    }
    if (kind === 'rc' || kind === 'rr') {
      const j = app.prepare('SELECT * FROM jobs WHERE source = ? AND id = ?').get(key.source, key.id);
      if (!j) return false;
      app.exec(RECRUITER_DDL);
      const card = cardMessage(key);
      const refresh = kind === 'rr';
      if (!refresh) {
        const cached = getCachedRecruiters(app, key);
        if (cached) {
          const extra = { ...(card ? { reply_to_message_id: card } : {}), ...recruiterMarkup(key.source, key.id) };
          const sent = await send(renderRecruiters(j, cached), extra);
          if (sent?.message_id) saveRecruiters(app, key, cached, sent.message_id);
          return true;
        }
      }
      const replyMid = refresh ? cb.message?.message_id : 0;
      if (refresh && replyMid) await setMarkup(replyMid, recruiterMarkup(key.source, key.id, { busy: true })).catch(() => {});
      else await showMarkup(key, { findingRecruiter: true });
      try {
        const data = await findRecruiters(j, { llm: recruiterLlm, model: recruiterModel, cv, ...(searchRecruiters ? { search: searchRecruiters } : {}), log });
        const markup = recruiterMarkup(key.source, key.id);
        if (refresh && replyMid) {
          await edit(replyMid, renderRecruiters(j, data), markup);
          saveRecruiters(app, key, data, replyMid);
        } else {
          const sent = await send(renderRecruiters(j, data), { ...(card ? { reply_to_message_id: card } : {}), ...markup });
          saveRecruiters(app, key, data, sent?.message_id ?? null);
          await showMarkup(key);
        }
      } catch (e) {
        log(`${key.source} ${key.id} recruiter search failed: ${e.message}`);
        if (refresh && replyMid) await setMarkup(replyMid, recruiterMarkup(key.source, key.id)).catch(() => {});
        else await showMarkup(key);
        await send('Не вдалося знайти рекрутера, спробуй ще раз.').catch(() => {});
      }
      return true;
    }
  } else {
    const replyTo = msg?.reply_to_message?.message_id;
    if (!replyTo || !msg.text) return false;
    key = app.prepare('SELECT source, id FROM cards WHERE message_id = ?').get(replyTo);
    if (!key) return false;
    dismiss(app, key);
    saveReason(app, key, msg.text.trim());
    trackMessage(app, msg.message_id, vacancyThread(key));
    await finish();
    return true;
  }
  const j = app.prepare('SELECT * FROM jobs WHERE source = ? AND id = ?').get(key.source, key.id);
  if (!j) return false;
  const card = cardMessage(key);
  await showMarkup(key, true);
  try {
    const company = fetchText ? await companyInfo(j, { app, fetchText }) : '';
    const r = await redraft(j, { run: llm, model, cv, company, samples: styleSamples(app) });
    // The Card only shows a Draft when it has Assessments; without them the Draft goes out as a separate message.
    const inCard = card && app.prepare('SELECT 1 FROM assessments WHERE source = ? AND id = ? AND result IS NOT NULL').get(key.source, key.id);
    const messageId = inCard ? card : (await send(renderDraft(r.draft))).message_id;
    app.prepare('INSERT OR REPLACE INTO redrafts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key.source, key.id, messageId, r.draft, null, r.model ?? null, r.promptVersion, r.raw, new Date().toISOString());
    if (inCard) await edit(card, cardText(app, lists, j), cardMarkup(key.source, key.id, cardState(app, key)));
    else await showMarkup(key);
  } catch (e) {
    log(`${key.source} ${key.id} redraft failed: ${e.message}`);
    await showMarkup(key);
    await send('Не вдалося перегенерувати Чернетку, спробуй ще раз.').catch(() => {});
  }
  return true;
}

// `offset` + `saveOffset` let a restart resume where it stopped: Telegram redelivers every update it was not told to skip.
export async function poll({ getUpdates, handle, log, signal, offset = 0, saveOffset = () => {}, tick = async () => {} }) {
  while (!signal?.aborted) {
    try { await tick(); } catch (e) { log(`tick failed: ${e.message}`); }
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
  const { sendMessage, editMessageText, editMessageReplyMarkup, deleteMessage, answerCallbackQuery, getUpdates } = await import('./telegram.js');
  const { runCli, DEFAULT_CMD } = await import('./llm.js');
  const { HEADERS } = await import('./net.js');
  const { readFileSync } = await import('node:fs');
  const { TELEGRAM_BOT_TOKEN: token, OWNER_CHAT_ID: owner } = process.env;
  if (!token || !owner) { console.error('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID'); process.exit(1); }
  const cvFile = process.env.CV_FILE ?? 'cv/cv.json';
  let cv;
  try { cv = readFileSync(cvFile, 'utf8'); } catch { console.error(`CV not found at ${cvFile}`); process.exit(1); }
  const llmCmd = process.env.LLM_CMD || DEFAULT_CMD;
  const recruiterCmd = process.env.LLM_CMD_RECRUITER || llmCmd;
  const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
  const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
  app.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
  app.exec(STATE_DDL + ';' + REDRAFT_DDL + ';' + COMPANY_DDL + ';' + APPLICATION_DDL + ';' + RECRUITER_DDL);
  const { loadList } = await import('./facts.js');
  const deps = {
    app, owner, cv, log, model: llmCmd, recruiterModel: recruiterCmd,
    lists: { agencies: loadList(process.env.AGENCY_LIST ?? 'lists/agencies.txt') },
    send: (text, extra) => sendMessage(token, owner, text, extra),
    edit: (messageId, text, extra) => editMessageText(token, owner, messageId, text, extra),
    setMarkup: (messageId, extra) => editMessageReplyMarkup(token, owner, messageId, extra),
    answer: (id) => answerCallbackQuery(token, id),
    remove: (messageId) => deleteMessage(token, owner, messageId),
    syncOutreach: async () => {
      const { NOTION_TOKEN, NOTION_OUTREACH_DS_ID } = process.env;
      if (!NOTION_TOKEN || !NOTION_OUTREACH_DS_ID) return;
      const { notionClient } = await import('./notion.js');
      await pushOutreach(app, notionClient(NOTION_TOKEN), NOTION_OUTREACH_DS_ID);
    },
    llm: (prompt) => runCli(llmCmd, prompt),
    recruiterLlm: (prompt) => runCli(recruiterCmd, prompt),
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
    tick: () => sweep(app, deps.remove, { log }),
    offset: saved ? +saved.v : 0,
    saveOffset: (o) => app.prepare("INSERT OR REPLACE INTO bot_state VALUES ('offset', ?)").run(String(o)),
  });
}
