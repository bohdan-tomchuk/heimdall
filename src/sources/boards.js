// Company boards (ATS): the Owner's list of boards -> postings fed into the live pass as one Source per platform.
// List format: "Company | platform:slug [platform:slug ...]" (job sites: "| platform:slug", no company), "#" starts a comment. The list stays out of git (lists/boards.example.txt shows the shape).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { runPass, initDb } from './live.js';
import { classify, inBoardSegment, accessibleFromUkraine } from '../vacancy/classifier.js';
import { JOBS_INSERT, jobValues, ensureBoardState } from '../storage/store.js';

const CLOSE_BUDGET = 10;
const wanted = (j) => inBoardSegment(j) && accessibleFromUkraine(j);

// Job sites list postings of many companies: their rows carry no company name, the Publisher comes from each posting.
export const JOB_SITES = new Set(['wwr', 'remotive', 'nofluffjobs', 'jobgether', 'wellfound', 'linkedin', 'himalayas']);
export const PLATFORMS = new Set(['ashby', 'bamboohr', 'breezy', 'greenhouse', 'lever', 'oracle', 'peopleforce', 'recruitee', 'smartrecruiters', 'site', 'teamtailor', 'workable', 'workday', ...JOB_SITES]);

export function parseBoards(text) {
  const rows = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const fail = (why) => { throw new Error(`boards list line ${i + 1}: ${why} ("${raw.trim()}")`); };
    const [company, rest, ...extra] = line.split('|').map((s) => s.trim());
    if (!rest || extra.length) fail('expected "Company | platform:slug"');
    const boards = rest.split(/\s+/).map((b) => {
      const m = b.match(/^([a-z]+):(\S+)$/);
      if (!m) fail(`bad board "${b}", expected platform:slug`);
      if (!PLATFORMS.has(m[1])) fail(`unknown platform "${m[1]}"`);
      if (m[1] === 'linkedin' && /(^|&)f_TPR=/.test(m[2])) fail('linkedin slug must not carry f_TPR (a sliding window would close open Vacancies)');
      return { platform: m[1], slug: m[2] };
    });
    if (!company && !boards.every((b) => JOB_SITES.has(b.platform))) fail('company name is required for company boards');
    rows.push({ company, boards });
  });
  return rows;
}

export const loadBoards = (path) => parseBoards(readFileSync(path, 'utf8'));

// Sorted-key JSON, so the same posting hashes the same whatever order the platform put its keys in.
const stable = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const hashOf = (posting) => createHash('sha1').update(stable(posting)).digest('hex');

// Minutes left before a platform's boards may be passed again (<= 0: due now). No interval or no pass yet: due now.
// A failed attempt counts too (last_try), so a blocked site is tried once per interval, not on every timer tick.
function minutesUntilDue(app, platform, minIntervalMin, passAt) {
  if (!minIntervalMin) return 0;
  const last = app.prepare('SELECT max(coalesce(last_try, last_pass)) t FROM board_state WHERE source = ?').get(platform).t;
  if (!last) return 0;
  return minIntervalMin - (Date.parse(passAt) - Date.parse(last)) / 60_000;
}

// One live pass per platform over all its boards. A board that fails to load is logged; the rest go on.
// Each board that loaded is reconciled with the Vacancies already known for it: a changed posting is a new Revision
// (a Card only if the edit moved it into the Segment), a missing one gets a closing date, a returned one loses it.
// A board that did not load closes nothing; a board dropped from the list is not touched at all. When it returns, what vanished
// meanwhile is closed at its last pass with an estimated closing date (closed_estimated), since the real day is unknown.
// A driver whose list lacks the text has detail(slug, item) -> detail JSON; it is asked only for postings not known yet
// (and for known ones whose list entry changed). The stored posting is then the list entry plus `detail`.
// A driver may set minIntervalMin: a pass comes sooner than that after the last one for its boards is skipped (nothing closed, nothing frozen).
// A driver may set detailsPerPass: past it, postings needing a detail wait for the next pass (parked), so a backlog drains instead of bursting.
// A driver with isClosed(slug, {id,url}) -> boolean (throws when unknown) confirms a missing posting's closing instead of assuming it; frozen boards are still closed by estimate.
// deps: rows (parsed list), drivers: { platform: { list(slug) -> [{id,url,posting}], detail?(slug,item), parse(posting,{company}) } }, plus runPass deps.
export async function runBoards({ rows, drivers, app, raw, log = () => {}, forceSilent = false, ...deps }) {
  initDb(app, raw);
  const stateIsNew = !app.prepare("SELECT 1 FROM sqlite_master WHERE name = 'board_state'").get();
  ensureBoardState(app);
  if (stateIsNew) app.exec('INSERT OR IGNORE INTO board_state (source, board) SELECT DISTINCT source, board FROM live WHERE board IS NOT NULL');
  const passAt = new Date().toISOString();
  const result = {};
  for (const [platform, drv] of Object.entries(drivers)) {
    const boards = rows.flatMap((r) => r.boards.filter((b) => b.platform === platform).map((b) => ({ ...b, company: r.company })));
    if (!boards.length) continue;
    const waitMin = minutesUntilDue(app, platform, drv.minIntervalMin, passAt);
    if (waitMin > 0) { log(`${platform}: skipped, next in ${Math.ceil(waitMin)} min`); continue; }
    // ponytail: only boards that already have a row get last_try; a board whose very first attempt fails is retried every tick.
    app.prepare('UPDATE board_state SET last_try = ? WHERE source = ?').run(passAt, platform);
    const companyOf = new Map(boards.map((b) => [b.slug, b.company]));
    // A board is silent until it has been through a pass; one dropped from the list and back again starts silent again.
    const state = new Map(app.prepare('SELECT * FROM board_state WHERE source = ?').all(platform).map((r) => [r.board, r]));
    const active = new Set([...state.values()].filter((r) => r.on_list).map((r) => r.board));
    const postings = new Map();
    const boardOf = new Map();
    const loaded = new Set();
    const unconfirmed = [];
    let failed = false;

    const toJob = (posting, board) => {
      const j = drv.parse(posting, { company: companyOf.get(board) ?? board });
      j.company_slug = board;
      return Object.assign(j, classify(j));
    };
    let detailsLeft = drv.detailsPerPass ?? Infinity;
    const withDetail = async (slug, item) => {
      if (!drv.detail) return item.posting;
      if (detailsLeft-- <= 0) throw new Error('detail budget for this pass is spent');
      return { ...item.posting, detail: await drv.detail(slug, item) };
    };
    const reconcile = async (slug, listed) => {
      const present = new Set(listed.map((i) => i.id));
      const frozen = state.get(slug)?.on_list === 0;
      const known = new Map(app.prepare('SELECT * FROM jobs WHERE source = ? AND board = ?').all(platform, slug).map((j) => [String(j.id), j]));
      for (const [id, old] of known) {
        if (!present.has(id)) {
          if (old.closed_at != null) continue;
          const close = (at, estimated) => app.prepare('UPDATE jobs SET closed_at = ?, closed_estimated = ? WHERE source = ? AND id = ?').run(at, estimated, platform, old.id);
          if (frozen) close(state.get(slug).last_pass ?? old.fetched_at, 1);
          else if (drv.isClosed) unconfirmed.push({ slug, old });
          else close(passAt, null);
          continue;
        }
        if (old.closed_at != null) app.prepare('UPDATE jobs SET closed_at = NULL, closed_estimated = NULL WHERE source = ? AND id = ?').run(platform, old.id);
        const prev = raw.prepare('SELECT revision, html FROM raw WHERE source = ? AND id = ? AND status = 200 ORDER BY revision DESC LIMIT 1').get(platform, id);
        if (!prev) continue;
        const { detail: _, ...prevListed } = JSON.parse(gunzipSync(prev.html).toString('utf8'));
        if (hashOf(prevListed) === hashOf(postings.get(id))) continue;
        let posting;
        try {
          posting = await withDetail(slug, listed.find((i) => i.id === id));
        } catch (e) {
          log(`${platform}:${slug} detail of ${id} failed: ${e.message}`);
          continue;
        }
        raw.prepare('INSERT INTO raw (source, id, revision, status, url, html, fetched_at) VALUES (?, ?, ?, 200, ?, ?, ?)')
          .run(platform, id, prev.revision + 1, old.url, gzipSync(JSON.stringify(posting)), passAt);
        const j = toJob(posting, slug);
        j.id = old.id; j.source = platform; j.fetched_at = passAt; j.board = slug; j.closed_at = null; j.checked_at = old.checked_at; j.in_export = +wanted(j);
        app.prepare(JOBS_INSERT).run(...jobValues(j));
        if (j.in_export && !old.in_export) app.prepare("UPDATE live SET state = 'fetched', silent = ? WHERE source = ? AND id = ?").run(forceSilent ? 1 : 0, platform, id);
      }
    };

    // Missing from the list is not closed for a driver with isClosed: the posting page decides, CLOSE_BUDGET checks per pass, least recently checked first.
    const confirmClosures = async () => {
      unconfirmed.sort((a, b) => (a.old.checked_at ?? '').localeCompare(b.old.checked_at ?? ''));
      for (const { slug, old } of unconfirmed.slice(0, CLOSE_BUDGET)) {
        try {
          const closed = await drv.isClosed(slug, { id: String(old.id), url: old.url });
          app.prepare('UPDATE jobs SET checked_at = ?, closed_at = ? WHERE source = ? AND id = ?').run(passAt, closed ? passAt : null, platform, old.id);
        } catch (e) {
          log(`${platform}:${slug} closed check of ${old.id} failed: ${e.message}`);
        }
      }
    };

    result[platform] = await runPass({
      ...deps, source: platform, app, raw, log,
      feed: async () => {
        const items = [];
        for (const { slug } of boards) {
          try {
            const listed = (await drv.list(slug)).map((i) => ({ ...i, id: String(i.id) }));
            for (const { id, posting } of listed) { postings.set(id, posting); boardOf.set(id, slug); }
            await reconcile(slug, listed);
            loaded.add(slug);
            for (const { id, url } of listed) items.push({ id, url, board: slug });
          } catch (e) {
            failed = true;
            log(`${platform}:${slug} board failed: ${e.message}`);
          }
        }
        await confirmClosures();
        return items;
      },
      silent: (item) => forceSilent || !active.has(item.board),
      forceSilent,
      wanted,
      // Not listed: gone from the board (404), unless a board failed to load, then it is only unknown (parked).
      fetchPage: async (id, url) => {
        const key = String(id);
        if (postings.has(key)) {
          const slug = boardOf.get(key);
          try {
            const posting = await withDetail(slug, { id: key, url, posting: postings.get(key) });
            return { status: 200, url, html: JSON.stringify(posting) };
          } catch (e) {
            log(`${platform}:${slug} detail of ${id} failed: ${e.message}`);
            return { status: 503, url };
          }
        }
        return { status: failed ? 503 : 404, url };
      },
      parse: ({ html, board }) => toJob(JSON.parse(html), board),
    });
    for (const slug of loaded) {
      app.prepare(`INSERT INTO board_state (source, board, first_pass, last_pass) VALUES (?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET last_pass = excluded.last_pass, on_list = 1`).run(platform, slug, passAt, passAt);
    }
  }
  const onList = new Set(rows.flatMap((r) => r.boards.map((b) => `${b.platform}:${b.slug}`)));
  for (const { source, board } of app.prepare('SELECT * FROM board_state').all()) {
    if (!onList.has(`${source}:${board}`)) app.prepare('UPDATE board_state SET on_list = 0 WHERE source = ? AND board = ?').run(source, board);
  }
  return result;
}
