// Live pass (oneshot, run by hand now, by a systemd timer later): feed -> fetch -> raw.db -> parse+classify -> app.db -> Telegram Card.
// Per-vacancy state lives in app.db:live (discovered -> fetched -> ready -> sent | done), every step is resumable:
// a crash or a Telegram failure leaves the row where it was and the next pass continues. At-least-once: a crash
// between the Telegram reply and the state update can repeat one Card.
// First pass on an empty `live` table (per source) stores and classifies what the feed shows but sends no Cards.
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { inSegment, classify } from './classifier.js';
import { cardText, cardMarkup } from './card.js';
import { loadList } from './facts.js';
import { loadProfile, exceedsExperience } from './profile.js';
import { findTwin } from './twin.js';
import { assess } from './llm.js';
import { companyInfo, COMPANY_DDL } from './company.js';
import { APPLICATION_DDL, REDRAFT_DDL, styleSamples, cardState } from './applications.js';
import { RECRUITER_DDL } from './recruiter.js';
import { trackMessage, vacancyThread } from './chat.js';
import { runBoards, loadBoards } from './boards.js';
import { RAW_DDL, JOBS_DDL, JOBS_INSERT, jobValues, ensureJobsColumns } from './store.js';

export const LIVE_DDL = `CREATE TABLE IF NOT EXISTS live (
  source TEXT NOT NULL, id INTEGER NOT NULL, url TEXT NOT NULL,
  state TEXT NOT NULL,       -- discovered | fetched | ready | sent | done
  silent INTEGER NOT NULL,   -- 1 = first pass: no Card
  discovered_at TEXT NOT NULL,
  board TEXT,                -- company board slug (null for site Sources)
  PRIMARY KEY (source, id)) WITHOUT ROWID`;

// A sent Card's Telegram message, and the Twins folded into it ("also on <Source>").
// drafts/packages: Draft and Submission Package messages sent apart from the Card before the Draft moved into it; kept so replies to old Drafts still work.
export const CARD_DDL = `CREATE TABLE IF NOT EXISTS cards (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS drafts (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS packages (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS card_twins (
  card_source TEXT NOT NULL, card_id INTEGER NOT NULL, source TEXT NOT NULL, id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID`;

// One row per Vacancy the LLM answered for: the full section C result (analytics), model and prompt version.
// result NULL = the answer stayed invalid after the retry; the Card goes without Assessments for good.
export const ASSESS_DDL = `CREATE TABLE IF NOT EXISTS assessments (
  source TEXT NOT NULL, id INTEGER NOT NULL, model TEXT, prompt_version TEXT NOT NULL,
  raw TEXT, result TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID`;

const TWIN_DAYS = 30; // Twin candidates: Segment Vacancies with a Card from the last 30 days

export const GAP_MS = 2 * 3600e3; // the feeds cover ~2.5 h of flow; a longer silence may have lost Vacancies
export const META_DDL = 'CREATE TABLE IF NOT EXISTS live_pass (source TEXT PRIMARY KEY, ok_at TEXT NOT NULL) WITHOUT ROWID';

export function initDb(app, raw) {
  app.exec(JOBS_DDL + ';' + LIVE_DDL + ';' + META_DDL + ';' + CARD_DDL + ';' + ASSESS_DDL + ';' + COMPANY_DDL + ';' + APPLICATION_DDL + ';' + REDRAFT_DDL + ';' + RECRUITER_DDL);
  ensureJobsColumns(app);
  if (!app.prepare('PRAGMA table_info(live)').all().some((c) => c.name === 'board')) app.exec('ALTER TABLE live ADD COLUMN board TEXT');
  raw.exec(RAW_DDL);
}

// deps: feed() -> [{id,url}]; fetchPage(id,url) -> {status,url,html}; parse({id,url,html,fetchedAt}) -> job incl. classifier fields;
//       catchup({lastId, feed}) -> [{id,url}] (optional): ids missing from the feed after a gap > GAP_MS;
//       lists: {agencies} Set for the Card mark; send(text) -> Promise<{message_id}>;
//       loadProfile() -> Profile (optional): throws when profile.json is missing; the experience filter is then skipped;
//       fetchText(url) -> Promise<html> (optional): company page/site loader for the Draft context;
//       llm(prompt) -> Promise<string> (optional): raw CLI output; a rejection means 'try again next pass'; cv: CV text for the prompt;
//       silent(item) -> bool (optional): no Card for this discovered item; default: the first pass of the Source;
//       wanted(job) -> bool (optional): the job is worth a Card; default: the Segment;
//       edit(messageId, text) -> Promise, used when a Vacancy is a Twin of one that already has a Card. Returns counts for the log.
export async function runPass({ source, app, raw, feed, catchup, fetchPage, parse, silent, forceSilent = false, wanted = inSegment, send, edit, llm, model, cv = '', fetchText, loadProfile, lists = {}, log = () => {} }) {
  initDb(app, raw);
  const first = !app.prepare('SELECT 1 FROM live WHERE source = ?').get(source);
  const isSilent = forceSilent ? () => true : (silent ?? (() => first));
  // A job stored as closed but back in the feed was reopened (same id): fetch it again.
  const known = (id) => {
    if (app.prepare('SELECT 1 FROM live WHERE source = ? AND id = ?').get(source, id)) return true;
    const j = app.prepare('SELECT is_active FROM jobs WHERE source = ? AND id = ?').get(source, id);
    if (j) return !!j.is_active;
    return !!raw.prepare('SELECT 1 FROM raw WHERE source = ? AND id = ? AND status = 200').get(source, id);
  };
  const now = () => new Date().toISOString();
  const addLive = app.prepare('INSERT INTO live VALUES (?, ?, ?, ?, ?, ?, ?)');
  const setState = app.prepare('UPDATE live SET state = ? WHERE source = ? AND id = ?');
  const stats = { discovered: 0, sent: 0, failed: 0 };

  const items = [...await feed()];
  const lastOk = app.prepare('SELECT ok_at FROM live_pass WHERE source = ?').get(source)?.ok_at
    ?? app.prepare('SELECT max(discovered_at) AS t FROM live WHERE source = ?').get(source).t;
  let complete = true; // the gap (if any) is closed: only then does this pass count as a success
  if (catchup && lastOk && Date.now() - Date.parse(lastOk) > GAP_MS) {
    try {
      const lastId = app.prepare('SELECT max(id) AS m FROM live WHERE source = ?').get(source).m ?? 0;
      items.push(...await catchup({ lastId, feed: items }));
    } catch (e) {
      complete = false;
      items.length = 0; // discovering feed items alone would move lastId past the gap
      log(`${source} catch-up failed, retrying next pass: ${e.message}`);
    }
  }
  app.exec('BEGIN'); // a crash mid-discovery must not leave a half-known board that would stop being silent
  try {
    for (const item of items) {
      if (known(item.id)) continue;
      addLive.run(source, item.id, item.url, 'discovered', +isSilent(item), now(), item.board ?? null);
      stats.discovered++;
    }
    app.exec('COMMIT');
  } catch (e) {
    app.exec('ROLLBACK');
    throw e;
  }

  // Calls the LLM and stores its answer. Returns false when the CLI failed (nothing stored: retried next pass).
  const runLlm = async (j) => {
    try {
      const company = fetchText ? await companyInfo(j, { app, fetchText }) : '';
      const r = await assess(j, { run: llm, model, cv, company, samples: styleSamples(app) });
      app.prepare('INSERT OR REPLACE INTO assessments VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(j.source, j.id, r.model ?? null, r.promptVersion, r.raw, r.result && JSON.stringify(r.result), now());
      return true;
    } catch (e) {
      log(`${j.source} ${j.id} LLM failed, Card goes with Facts: ${e.message}`);
      return false;
    }
  };

  const markup = (j) => cardMarkup(j.source, j.id, cardState(app, j));
  const twinSince = new Date(Date.now() - TWIN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const twinCandidates = (j) => app.prepare(`SELECT j.*, c.message_id FROM cards c JOIN jobs j ON j.source = c.source AND j.id = c.id
    WHERE c.source != ? AND c.message_id > 0 AND j.in_export = 1 AND COALESCE(j.date, '9') >= ?`).all(j.source, twinSince); // live DOU pages carry no date: NULL stays a candidate, as in parse.js

  const todo = app.prepare("SELECT * FROM live WHERE source = ? AND state NOT IN ('sent', 'done') ORDER BY id").all(source);
  for (const row of todo) {
    const { id, url } = row;
    let state = row.state;
    const move = (s) => { setState.run(s, source, id); state = s; };
    try {
      if (state === 'discovered') {
        const r = await fetchPage(id, url);
        if (r.status !== 200 && r.status !== 404 && r.status !== 299) continue; // parked (ban / flaky): retry next pass
        if (r.status !== 404) raw.prepare('INSERT OR REPLACE INTO raw (source, id, status, url, html, fetched_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(source, id, r.status, r.url, gzipSync(r.html), now());
        move(r.status === 200 ? 'fetched' : 'done');
      }
      if (state === 'fetched') {
        const p = raw.prepare('SELECT url, html, fetched_at FROM raw WHERE source = ? AND id = ? AND status = 200 ORDER BY revision DESC LIMIT 1').get(source, id);
        const j = parse({ id, url: p.url, html: gunzipSync(p.html).toString('utf8'), fetchedAt: p.fetched_at, board: row.board });
        j.id = id; j.source = source; j.fetched_at = p.fetched_at; j.board = row.board; j.in_export = +wanted(j);
        app.prepare(JOBS_INSERT).run(...jobValues(j));
        const carded = !!j.in_export && j.is_active && !row.silent && !forceSilent;
        let profile = null;
        if (carded && loadProfile) { try { profile = loadProfile(); } catch { /* no profile: no experience filter */ } }
        move(carded && !exceedsExperience(profile, j) ? 'ready' : 'done');
      }
      if (state === 'ready') {
        if (forceSilent) {
          move('done');
          continue;
        }
        const j = app.prepare('SELECT * FROM jobs WHERE source = ? AND id = ?').get(source, id);
        const twin = findTwin(j, twinCandidates(j));
        if (twin) {
          app.prepare('INSERT OR IGNORE INTO card_twins VALUES (?, ?, ?, ?)').run(twin.source, twin.id, source, id);
          await edit(twin.message_id, cardText(app, lists, twin), markup(twin));
        } else {
          if (llm) await runLlm(j);
          const msg = await send(cardText(app, lists, j), markup(j));
          app.prepare('INSERT OR REPLACE INTO cards VALUES (?, ?, ?)').run(source, id, msg?.message_id ?? 0);
          trackMessage(app, msg?.message_id, vacancyThread(j));
          stats.sent++;
        }
        move('sent');
      }
    } catch (e) {
      stats.failed++;
      log(`${source} ${id} stuck at ${state}: ${e.message}`);
    }
  }
  if (llm && !forceSilent) { // Cards sent without Assessments (LLM was down): fill them in by editing the Card
    const pending = app.prepare(`SELECT j.*, c.message_id FROM cards c JOIN jobs j ON j.source = c.source AND j.id = c.id
      WHERE c.source = ? AND c.message_id > 0 AND NOT EXISTS (SELECT 1 FROM assessments a WHERE a.source = c.source AND a.id = c.id)
      ORDER BY c.id`).all(source);
    for (const j of pending) {
      if (!await runLlm(j)) break; // CLI down or out of quota: stop, no point hammering it
      try {
        await edit(j.message_id, cardText(app, lists, j), markup(j));
        stats.assessed = (stats.assessed ?? 0) + 1;
      } catch (e) {
        stats.failed++;
        log(`${source} ${j.id} Card edit failed: ${e.message}`);
      }
    }
  }
  if (complete) app.prepare('INSERT OR REPLACE INTO live_pass VALUES (?, ?)').run(source, now());
  return stats;
}

// ---------- CLI ----------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { createFetcher, HEADERS } = await import('./net.js');
  const { sendMessage, editMessageText } = await import('./telegram.js');
  const { runCli, DEFAULT_CMD, budgeted } = await import('./llm.js');
  const { readFileSync, existsSync } = await import('node:fs');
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
      const drv = await import(`./drivers/${platform}.js`);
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
    const drv = await import(`./drivers/${source}.js`);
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
    const { pushCards, settleUndecided, notionClient } = await import('./notion.js');
    const notion = notionClient(NOTION_TOKEN);
    log('undecided:', await settleUndecided(app, notion));
    log('notion push:', await pushCards(app, notion, NOTION_DATA_SOURCE_ID));
  }
}
