// Company boards (ATS): the Owner's list of boards -> postings fed into the live pass as one Source per platform.
// List format: "Company | platform:slug [platform:slug ...]" (job sites: "| platform:slug", no company), "#" starts a comment. The list stays out of git (lists/boards.example.txt shows the shape).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { runPass, initDb } from './live.js';
import { classify, inBoardSegment, accessibleFromUkraine } from './classifier.js';
import { JOBS_INSERT, jobValues, ensureBoardState } from './store.js';

const wanted = (j) => inBoardSegment(j) && accessibleFromUkraine(j);

// Job sites list postings of many companies: their rows carry no company name, the Publisher comes from each posting.
export const JOB_SITES = new Set(['wwr', 'remotive', 'nofluffjobs', 'jobgether', 'wellfound', 'linkedin']);
export const PLATFORMS = new Set(['ashby', 'bamboohr', 'breezy', 'greenhouse', 'lever', 'peopleforce', 'recruitee', 'smartrecruiters', 'site', 'teamtailor', 'workable', 'workday', ...JOB_SITES]);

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

// One live pass per platform over all its boards. A board that fails to load is logged; the rest go on.
// Each board that loaded is reconciled with the Vacancies already known for it: a changed posting is a new Revision
// (a Card only if the edit moved it into the Segment), a missing one gets a closing date, a returned one loses it.
// A board that did not load closes nothing; a board dropped from the list is not touched at all. When it returns, what vanished
// meanwhile is closed at its last pass with an estimated closing date (closed_estimated), since the real day is unknown.
// A driver whose list lacks the text has detail(slug, item) -> detail JSON; it is asked only for postings not known yet
// (and for known ones whose list entry changed). The stored posting is then the list entry plus `detail`.
// deps: rows (parsed list), drivers: { platform: { list(slug) -> [{id,url,posting}], detail?(slug,item), parse(posting,{company}) } }, plus runPass deps.
export async function runBoards({ rows, drivers, app, raw, log = () => {}, ...deps }) {
  initDb(app, raw);
  const stateIsNew = !app.prepare("SELECT 1 FROM sqlite_master WHERE name = 'board_state'").get();
  ensureBoardState(app);
  if (stateIsNew) app.exec('INSERT OR IGNORE INTO board_state (source, board) SELECT DISTINCT source, board FROM live WHERE board IS NOT NULL');
  const passAt = new Date().toISOString();
  const result = {};
  for (const [platform, drv] of Object.entries(drivers)) {
    const boards = rows.flatMap((r) => r.boards.filter((b) => b.platform === platform).map((b) => ({ ...b, company: r.company })));
    if (!boards.length) continue;
    const companyOf = new Map(boards.map((b) => [b.slug, b.company]));
    // A board is silent until it has been through a pass; one dropped from the list and back again starts silent again.
    const state = new Map(app.prepare('SELECT * FROM board_state WHERE source = ?').all(platform).map((r) => [r.board, r]));
    const active = new Set([...state.values()].filter((r) => r.on_list).map((r) => r.board));
    const postings = new Map();
    const boardOf = new Map();
    const loaded = new Set();
    let failed = false;

    const toJob = (posting, board) => {
      const j = drv.parse(posting, { company: companyOf.get(board) ?? board });
      j.company_slug = board;
      return Object.assign(j, classify(j));
    };
    const withDetail = async (slug, item) => (drv.detail ? { ...item.posting, detail: await drv.detail(slug, item) } : item.posting);
    const reconcile = async (slug, listed) => {
      const present = new Set(listed.map((i) => i.id));
      const frozen = state.get(slug)?.on_list === 0;
      const known = new Map(app.prepare('SELECT * FROM jobs WHERE source = ? AND board = ?').all(platform, slug).map((j) => [String(j.id), j]));
      for (const [id, old] of known) {
        if (!present.has(id)) {
          if (old.closed_at == null) {
            app.prepare('UPDATE jobs SET closed_at = ?, closed_estimated = ? WHERE source = ? AND id = ?')
              .run(frozen ? state.get(slug).last_pass ?? old.fetched_at : passAt, frozen ? 1 : null, platform, old.id);
          }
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
        j.id = old.id; j.source = platform; j.fetched_at = passAt; j.board = slug; j.closed_at = null; j.in_export = +wanted(j);
        app.prepare(JOBS_INSERT).run(...jobValues(j));
        if (j.in_export && !old.in_export) app.prepare("UPDATE live SET state = 'fetched', silent = 0 WHERE source = ? AND id = ?").run(platform, id);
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
        return items;
      },
      silent: (item) => !active.has(item.board),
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
