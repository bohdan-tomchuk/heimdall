import { sendMessage, deleteMessage } from '../src/chat/telegram.js';
import { runCli, DEFAULT_CMD } from '../src/card/llm.js';
import { notionClient } from '../src/applications/notion.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { loadList } from '../src/vacancy/facts.js';
import { RECRUITER_DDL } from '../src/outreach/recruiter.js';
import { OUTREACH_DDL, pushOutreach, notionBlocked, remindInvited, runOutreach } from '../src/outreach/outreach.js';

const { TELEGRAM_BOT_TOKEN: token, OWNER_CHAT_ID: chat } = process.env;
if (!token || !chat) { console.error('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID'); process.exit(1); }
const cv = readFileSync(process.env.CV_FILE ?? 'cv/cv.json', 'utf8');
const cmd = process.env.LLM_CMD_RECRUITER || process.env.LLM_CMD || DEFAULT_CMD;
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
app.exec('PRAGMA busy_timeout = 10000');
app.exec(OUTREACH_DDL + ';' + RECRUITER_DDL);
const send = (text, extra) => sendMessage(token, chat, text, extra);
log('outreach reminders:', await remindInvited(app, { send, remove: (messageId) => deleteMessage(token, chat, messageId), log }));
const blocked = loadList(process.env.NO_OUTREACH_LIST ?? 'lists/no-outreach.txt');
const { NOTION_TOKEN, NOTION_DATA_SOURCE_ID } = process.env;
if (NOTION_TOKEN && NOTION_DATA_SOURCE_ID) {
  // Without the Notion list a company that rejected the Owner could get outreach: stop rather than guess.
  for (const k of await notionBlocked(notionClient(NOTION_TOKEN), NOTION_DATA_SOURCE_ID)) blocked.add(k);
}
const r = await runOutreach(app, {
  daily: +(process.env.OUTREACH_DAILY || 10),
  blocked,
  send,
  llm: (p) => runCli(cmd, p), model: cmd, cv,
  prompt: readFileSync(new URL('../prompts/outreach.md', import.meta.url), 'utf8'),
  log,
});
log(`outreach: tried ${r.tried}, sent ${r.found}`);
if (NOTION_TOKEN && process.env.NOTION_OUTREACH_DS_ID) {
  log('notion:', await pushOutreach(app, notionClient(NOTION_TOKEN), process.env.NOTION_OUTREACH_DS_ID));
}
