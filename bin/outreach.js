import { readFileSync } from 'node:fs';
import { loadList } from '../src/vacancy/facts.js';
import { RECRUITER_DDL } from '../src/outreach/recruiter.js';
import { OUTREACH_DDL, pushOutreach, notionBlocked, remindInvited, runOutreach } from '../src/outreach/outreach.js';
import { readConfig } from '../src/config.js';
import { log, fail, openDb, readCv, llmFor, telegramClient, notionFor } from '../src/runtime.js';

const config = readConfig();
const telegram = telegramClient(config);
if (!telegram) fail('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID');
const cv = readCv(config);
const llm = llmFor(config, 'recruiter');
const app = openDb(config.appDb);
app.exec(OUTREACH_DDL + ';' + RECRUITER_DDL);
const { send, remove } = telegram;
log('outreach reminders:', await remindInvited(app, { send, remove, log }));
const blocked = loadList(config.noOutreachList);
const notion = notionFor(config, 'cards');
if (notion) {
  // Without the Notion list a company that rejected the Owner could get outreach: stop rather than guess.
  for (const k of await notionBlocked(notion, config.notion.cards)) blocked.add(k);
}
const r = await runOutreach(app, {
  daily: config.outreachDaily,
  blocked,
  send,
  llm: llm.run, model: llm.model, cv,
  prompt: readFileSync(new URL('../prompts/outreach.md', import.meta.url), 'utf8'),
  log,
});
log(`outreach: tried ${r.tried}, sent ${r.found}`);
const outreachNotion = notionFor(config, 'outreach');
if (outreachNotion) {
  log('notion:', await pushOutreach(app, outreachNotion, config.notion.outreach));
}
