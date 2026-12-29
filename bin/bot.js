import { loadList } from '../src/vacancy/facts.js';
import { sweep } from '../src/chat/chat.js';
import { pushOutreach } from '../src/outreach/outreach.js';
import { handleUpdate, poll } from '../src/chat/bot.js';
import { readConfig } from '../src/config.js';
import { openApp } from '../src/storage/store.js';
import { log, fail, readCv, llmFor, telegramClient, notionFor, fetchText } from '../src/runtime.js';

const config = readConfig();
const telegram = telegramClient(config);
if (!telegram) fail('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID');
const cv = readCv(config);
const llm = llmFor(config, 'default');
const recruiter = llmFor(config, 'recruiter');
const app = openApp(config.appDb);
const deps = {
  app, owner: config.telegram.owner, cv, log, model: llm.model, recruiterModel: recruiter.model,
  lists: { agencies: loadList(config.agencyList) },
  send: telegram.send,
  edit: telegram.edit,
  setMarkup: telegram.setMarkup,
  answer: telegram.answer,
  remove: telegram.remove,
  syncOutreach: async () => {
    const notion = notionFor(config, 'outreach');
    if (notion) await pushOutreach(app, notion, config.notion.outreach);
  },
  llm: llm.run,
  recruiterLlm: recruiter.run,
  fetchText,
};
log('bot started');
const saved = app.prepare("SELECT v FROM bot_state WHERE k = 'offset'").get();
await poll({
  getUpdates: telegram.getUpdates, handle: (u) => handleUpdate(u, deps), log,
  tick: () => sweep(app, deps.remove, { log }),
  offset: saved ? +saved.v : 0,
  saveOffset: (o) => app.prepare("INSERT OR REPLACE INTO bot_state VALUES ('offset', ?)").run(String(o)),
});
