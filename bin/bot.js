import { sendMessage, editMessageText, editMessageReplyMarkup, deleteMessage, answerCallbackQuery, getUpdates } from '../src/chat/telegram.js';
import { runCli, DEFAULT_CMD } from '../src/card/llm.js';
import { HEADERS } from '../src/sources/net.js';
import { readFileSync } from 'node:fs';
import { loadList } from '../src/vacancy/facts.js';
import { notionClient } from '../src/applications/notion.js';
import { DatabaseSync } from 'node:sqlite';
import { COMPANY_DDL } from '../src/vacancy/company.js';
import { APPLICATION_DDL, REDRAFT_DDL } from '../src/applications/applications.js';
import { sweep } from '../src/chat/chat.js';
import { pushOutreach } from '../src/outreach/outreach.js';
import { RECRUITER_DDL } from '../src/outreach/recruiter.js';
import { STATE_DDL, handleUpdate, poll } from '../src/chat/bot.js';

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
