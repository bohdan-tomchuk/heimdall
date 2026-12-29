import { createFetcher, HEADERS } from '../src/sources/net.js';
import { budgeted } from '../src/card/llm.js';
import { existsSync } from 'node:fs';
import { pushCards, settleUndecided } from '../src/applications/notion.js';
import * as cheerio from 'cheerio';
import { classify } from '../src/vacancy/classifier.js';
import { loadList } from '../src/vacancy/facts.js';
import { loadProfile } from '../src/card/profile.js';
import { runBoards, loadBoards } from '../src/sources/boards.js';
import { runPass } from '../src/sources/live.js';
import { readConfig } from '../src/config.js';
import { openApp, openRaw } from '../src/storage/store.js';
import { log, fail, readCv, llmFor, telegramClient, notionFor, fetchText } from '../src/runtime.js';

const config = readConfig();
const forceSilent = config.silent || process.argv.includes('--silent');
const cv = forceSilent ? '' : readCv(config);
const telegram = telegramClient(config);
if (!forceSilent && !telegram) fail('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID');
if (forceSilent) log('SILENT mode: catch-up into DB without LLM calls or Telegram Cards');
const app = openApp(config.appDb);
const raw = openRaw(config.rawDb);
const lists = { agencies: loadList(config.agencyList) };
const llm = llmFor(config, 'default');
const common = {
  app, raw, lists, log, forceSilent,
  fetchText: forceSilent ? null : fetchText,
  llm: forceSilent ? null : llm.run,
  model: llm.model,
  cv,
  loadProfile: () => loadProfile(config.profileFile),
  send: telegram?.send, // absent only in a silent run, which sends nothing
  edit: telegram?.edit,
};
// Company boards go first; a missing list file means none, a broken one stops the run with its line number.
if (existsSync(config.boardsList)) {
  const rows = loadBoards(config.boardsList);
  const drivers = {};
  // Vacancy pages read by the LLM, per pass. A fact-copying task: LLM_CMD_EXTRACT may name a cheaper model than the Assessments use.
  const extractLlm = forceSilent ? null : budgeted(llmFor(config, 'extract').run, config.extractPerPass);
  for (const platform of new Set(rows.flatMap((r) => r.boards.map((b) => b.platform)))) {
    const drv = await import(`../src/sources/drivers/${platform}.js`);
    // A blocked board fails its own pass; waiting out a ban here would starve Djinni/DOU behind the service timeout.
    const net = createFetcher(drv, { maxRate: config.rate, log, giveUpAfter: 2 * 60_000 });
    drivers[platform] = { ...drv, list: (slug) => drv.list(slug, { get: net.get }), detail: drv.detail && ((slug, item) => drv.detail(slug, item, { get: net.get, llm: extractLlm })), isClosed: drv.isClosed && ((slug, item) => drv.isClosed(slug, item, { get: net.get })) };
  }
  try {
    log('boards pass:', await runBoards({ ...common, rows, drivers }));
  } catch (e) {
    log(`boards pass failed: ${e.message}`);
  }
}
for (const source of config.sources) {
  const drv = await import(`../src/sources/drivers/${source}.js`);
  drv.prepare?.();
  const net = createFetcher(drv, { maxRate: config.rate, log });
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
const notion = forceSilent ? null : notionFor(config, 'cards');
if (notion) {
  log('undecided:', await settleUndecided(app, notion));
  log('notion push:', await pushCards(app, notion, config.notion.cards));
}
