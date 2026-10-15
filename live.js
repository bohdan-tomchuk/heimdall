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
import { renderCard } from './card.js';
import { facts, loadList } from './facts.js';
import { findTwin } from './twin.js';
import { RAW_DDL, JOBS_DDL, JOBS_INSERT, jobValues, ensureJobsColumns } from './store.js';

export const LIVE_DDL = `CREATE TABLE IF NOT EXISTS live (
  source TEXT NOT NULL, id INTEGER NOT NULL, url TEXT NOT NULL,
  state TEXT NOT NULL,       -- discovered | fetched | ready | sent | done
  silent INTEGER NOT NULL,   -- 1 = first pass: no Card
  discovered_at TEXT NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID`;

// A sent Card's Telegram message, and the Twins folded into it ("also on <Source>").
export const CARD_DDL = `CREATE TABLE IF NOT EXISTS cards (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS card_twins (
  card_source TEXT NOT NULL, card_id INTEGER NOT NULL, source TEXT NOT NULL, id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID`;

const TWIN_DAYS = 30; // Twin candidates: Segment Vacancies with a Card from the last 30 days

export const GAP_MS = 2 * 3600e3; // the feeds cover ~2.5 h of flow; a longer silence may have lost Vacancies
export const META_DDL = 'CREATE TABLE IF NOT EXISTS live_pass (source TEXT PRIMARY KEY, ok_at TEXT NOT NULL) WITHOUT ROWID';

// deps: feed() -> [{id,url}]; fetchPage(id,url) -> {status,url,html}; parse({id,url,html,fetchedAt}) -> job incl. classifier fields;
//       catchup({lastId, feed}) -> [{id,url}] (optional): ids missing from the feed after a gap > GAP_MS;
//       lists: {target, agencies} Sets for Card marks; send(text) -> Promise<{message_id}>;
//       edit(messageId, text) -> Promise, used when a Vacancy is a Twin of one that already has a Card. Returns counts for the log.
export async function runPass({ source, app, raw, feed, catchup, fetchPage, parse, send, edit, lists = {}, log = () => {} }) {
  app.exec(JOBS_DDL + ';' + LIVE_DDL + ';' + META_DDL + ';' + CARD_DDL);
  ensureJobsColumns(app);
  raw.exec(RAW_DDL);
  const first = !app.prepare('SELECT 1 FROM live WHERE source = ?').get(source);
  const known = (id) => app.prepare('SELECT 1 FROM live WHERE source = ? AND id = ? UNION ALL SELECT 1 FROM jobs WHERE source = ? AND id = ?').get(source, id, source, id)
    || raw.prepare('SELECT 1 FROM raw WHERE source = ? AND id = ? AND status = 200').get(source, id);
  const now = () => new Date().toISOString();
  const addLive = app.prepare('INSERT INTO live VALUES (?, ?, ?, ?, ?, ?)');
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
  for (const { id, url } of items) {
    if (known(id)) continue;
    addLive.run(source, id, url, 'discovered', +first, now());
    stats.discovered++;
  }

  const cardText = (j) => {
    const twins = app.prepare(`SELECT j.* FROM card_twins t JOIN jobs j ON j.source = t.source AND j.id = t.id
      WHERE t.card_source = ? AND t.card_id = ? ORDER BY j.source, j.id`).all(j.source, j.id);
    return renderCard(j, facts(j, app, lists), twins);
  };
  const twinSince = new Date(Date.now() - TWIN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const twinCandidates = (j) => app.prepare(`SELECT j.*, c.message_id FROM cards c JOIN jobs j ON j.source = c.source AND j.id = c.id
    WHERE c.source != ? AND c.message_id != 0 AND j.in_export = 1 AND j.date >= ?`).all(j.source, twinSince);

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
        const p = raw.prepare('SELECT url, html, fetched_at FROM raw WHERE source = ? AND id = ? AND status = 200').get(source, id);
        const j = parse({ id, url: p.url, html: gunzipSync(p.html).toString('utf8'), fetchedAt: p.fetched_at });
        j.source = source; j.fetched_at = p.fetched_at; j.in_export = +inSegment(j);
        app.prepare(JOBS_INSERT).run(...jobValues(j));
        move(inSegment(j) && j.is_active && !row.silent ? 'ready' : 'done');
      }
      if (state === 'ready') {
        const j = app.prepare('SELECT * FROM jobs WHERE source = ? AND id = ?').get(source, id);
        const twin = findTwin(j, twinCandidates(j));
        if (twin) {
          app.prepare('INSERT OR IGNORE INTO card_twins VALUES (?, ?, ?, ?)').run(twin.source, twin.id, source, id);
          await edit(twin.message_id, cardText(twin));
        } else {
          const msg = await send(cardText(j));
          app.prepare('INSERT OR REPLACE INTO cards VALUES (?, ?, ?)').run(source, id, msg?.message_id ?? 0);
          stats.sent++;
        }
        move('sent');
      }
    } catch (e) {
      stats.failed++;
      log(`${source} ${id} stuck at ${state}: ${e.message}`);
    }
  }
  if (complete) app.prepare('INSERT OR REPLACE INTO live_pass VALUES (?, ?)').run(source, now());
  return stats;
}

// ---------- CLI ----------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { createFetcher, HEADERS } = await import('./net.js');
  const { sendMessage, editMessageText } = await import('./telegram.js');
  const { TELEGRAM_BOT_TOKEN: token, OWNER_CHAT_ID: chat } = process.env;
  if (!token || !chat) { console.error('set TELEGRAM_BOT_TOKEN and OWNER_CHAT_ID'); process.exit(1); }
  const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
  const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
  const raw = new DatabaseSync(process.env.RAW_DB ?? 'raw.db');
  const lists = { target: loadList(process.env.TARGET_LIST ?? 'lists/target.txt'), agencies: loadList(process.env.AGENCY_LIST ?? 'lists/agencies.txt') };
  for (const db of [app, raw]) db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
  for (const source of (process.env.SOURCE ?? 'djinni,dou').split(',')) {
    const drv = await import(`./drivers/${source}.js`);
    drv.prepare?.();
    const net = createFetcher(drv, { maxRate: +(process.env.RATE ?? 1), log });
    try {
      const stats = await runPass({
        source, app, raw, lists, log,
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
        send: (text) => sendMessage(token, chat, text),
        edit: (messageId, text) => editMessageText(token, chat, messageId, text),
      });
      log(`${source} pass:`, stats);
    } catch (e) {
      log(`${source} pass failed: ${e.message}`);
    }
  }
}
