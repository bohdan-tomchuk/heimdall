import { createFetcher, HEADERS } from '../src/sources/net.js';
import { sendMessage, editMessageText } from '../src/chat/telegram.js';
import { runCli, DEFAULT_CMD, budgeted } from '../src/card/llm.js';
import { readFileSync, existsSync } from 'node:fs';
import { pushCards, settleUndecided, notionClient } from '../src/applications/notion.js';
import { DatabaseSync } from 'node:sqlite';
import * as cheerio from 'cheerio';
import { classify } from '../src/vacancy/classifier.js';
import { loadList } from '../src/vacancy/facts.js';
import { loadProfile } from '../src/card/profile.js';
import { runBoards, loadBoards } from '../src/sources/boards.js';
import { runPass } from '../src/sources/live.js';

const forceSilent = process.env.SILENT === '1' || process.argv.includes('--silent');
const cvFile = process.env.CV_FILE ?? 'cv/cv.json';
let cv = '';
if (!forceSilent) {
  try { cv = readFileSync(cvFile, 'utf8'); } catch { console.error(`CV not found at ${cvFile} (set CV_FILE; the CV stays outside git)`); process.exit(1); }
}
const llmCmd = process.env.LLM_CMD || DEFAULT_CMD;
const { TELEGRAM_BOT_TOKEN: token, OWNER_CHAT_ID: chat } = process.env;
if (!forceSilent && (!token || !chat)) { console.error('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID'); process.exit(1); }
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
if (forceSilent) log('SILENT mode: catch-up into DB without LLM calls or Telegram Cards');
const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
const raw = new DatabaseSync(process.env.RAW_DB ?? 'raw.db');
const lists = { agencies: loadList(process.env.AGENCY_LIST ?? 'lists/agencies.txt') };
for (const db of [app, raw]) db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
const common = {
  app, raw, lists, log, forceSilent,
  fetchText: forceSilent ? null : async (url) => {
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },
  llm: forceSilent ? null : (prompt) => runCli(llmCmd, prompt),
  model: llmCmd,
  cv,
  loadProfile: () => loadProfile(process.env.PROFILE_FILE ?? 'profile.json'),
  send: (text, extra) => sendMessage(token, chat, text, extra),
  edit: (messageId, text, extra) => editMessageText(token, chat, messageId, text, extra),
};
// Company boards go first; a missing list file means none, a broken one stops the run with its line number.
const boardsFile = process.env.BOARDS_LIST ?? 'lists/boards.txt';
if (existsSync(boardsFile)) {
  const rows = loadBoards(boardsFile);
  const drivers = {};
  // Vacancy pages read by the LLM, per pass. A fact-copying task: LLM_CMD_EXTRACT may name a cheaper model than the Assessments use.
  const extractCmd = process.env.LLM_CMD_EXTRACT || llmCmd;
  const extractLlm = forceSilent ? null : budgeted((prompt) => runCli(extractCmd, prompt), +(process.env.EXTRACT_PER_PASS || 20));
  for (const platform of new Set(rows.flatMap((r) => r.boards.map((b) => b.platform)))) {
    const drv = await import(`../src/sources/drivers/${platform}.js`);
    // A blocked board fails its own pass; waiting out a ban here would starve Djinni/DOU behind the service timeout.
    const net = createFetcher(drv, { maxRate: +(process.env.RATE ?? 1), log, giveUpAfter: 2 * 60_000 });
    drivers[platform] = { ...drv, list: (slug) => drv.list(slug, { get: net.get }), detail: drv.detail && ((slug, item) => drv.detail(slug, item, { get: net.get, llm: extractLlm })), isClosed: drv.isClosed && ((slug, item) => drv.isClosed(slug, item, { get: net.get })) };
  }
  try {
    log('boards pass:', await runBoards({ ...common, rows, drivers }));
  } catch (e) {
    log(`boards pass failed: ${e.message}`);
  }
}
for (const source of (process.env.SOURCE ?? 'djinni,dou').split(',')) {
  const drv = await import(`../src/sources/drivers/${source}.js`);
  drv.prepare?.();
  const net = createFetcher(drv, { maxRate: +(process.env.RATE ?? 1), log });
  try {
    const stats = await runPass({
      ...common, source,
      catchup: async ({ lastId, feed }) => {
        if (drv.catchupItems) return drv.catchupItems({ lastId, feed }); // derived from ids alone, no request
        const res = await fetch(drv.sitemapUrl, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`sitemap HTTP ${res.status}`);
        return drv.parseSitemap(await res.text(), lastId);
      },
      feed: async () => {
        const res = await fetch(drv.feedUrl, { headers: HEADERS, signal: AbortSignal.timeout(30_000) });
        const xml = await res.text();
        if (!res.ok || drv.isBanned(xml)) throw new Error(`feed HTTP ${res.status}`); // this source's pass fails; next timer tick retries
        return drv.parseFeed(xml);
      },
      fetchPage: net.get,
      parse: ({ id, url, html, fetchedAt }) => {
        const j = drv.parseJob({ id, url, html, fetchedAt, $: cheerio.load(html) });
        return Object.assign(j, classify(j));
      },
    });
    log(`${source} pass:`, stats);
  } catch (e) {
    log(`${source} pass failed: ${e.message}`);
  }
}
// Dashboard: optional, skipped without a Notion token or during a silent recovery pass.
const { NOTION_TOKEN, NOTION_DATA_SOURCE_ID } = process.env;
if (!forceSilent && NOTION_TOKEN && NOTION_DATA_SOURCE_ID) {
  const notion = notionClient(NOTION_TOKEN);
  log('undecided:', await settleUndecided(app, notion));
  log('notion push:', await pushCards(app, notion, NOTION_DATA_SOURCE_ID));
}
