// Company boards (ATS): the Owner's list of boards -> postings fed into the live pass as one Source per platform.
// List format: "Company | platform:slug [platform:slug ...]", "#" starts a comment. The list stays out of git (lists/boards.example.txt shows the shape).
import { readFileSync } from 'node:fs';
import { runPass, initDb } from './live.js';
import { classify, inBoardSegment } from './classifier.js';

export const PLATFORMS = new Set(['greenhouse']);

export function parseBoards(text) {
  const rows = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const fail = (why) => { throw new Error(`boards list line ${i + 1}: ${why} ("${raw.trim()}")`); };
    const [company, rest, ...extra] = line.split('|').map((s) => s.trim());
    if (!company || !rest || extra.length) fail('expected "Company | platform:slug"');
    const boards = rest.split(/\s+/).map((b) => {
      const m = b.match(/^([a-z]+):(\S+)$/);
      if (!m) fail(`bad board "${b}", expected platform:slug`);
      if (!PLATFORMS.has(m[1])) fail(`unknown platform "${m[1]}"`);
      return { platform: m[1], slug: m[2] };
    });
    rows.push({ company, boards });
  });
  return rows;
}

export const loadBoards = (path) => parseBoards(readFileSync(path, 'utf8'));

// One live pass per platform over all its boards. A board that fails to load is logged; the rest go on.
// deps: rows (parsed list), drivers: { platform: { list(slug) -> [{id,url,posting}], parse(posting,{company}) } }, plus runPass deps.
export async function runBoards({ rows, drivers, app, raw, log = () => {}, ...deps }) {
  initDb(app, raw);
  const result = {};
  for (const [platform, drv] of Object.entries(drivers)) {
    const boards = rows.flatMap((r) => r.boards.filter((b) => b.platform === platform).map((b) => ({ ...b, company: r.company })));
    if (!boards.length) continue;
    const companyOf = new Map(boards.map((b) => [b.slug, b.company]));
    const seen = new Set(app.prepare('SELECT DISTINCT board FROM live WHERE source = ? AND board IS NOT NULL').all(platform).map((r) => r.board));
    const postings = new Map();
    let failed = false;
    result[platform] = await runPass({
      ...deps, source: platform, app, raw, log,
      feed: async () => {
        const items = [];
        for (const { slug } of boards) {
          try {
            for (const { id, url, posting } of await drv.list(slug)) {
              postings.set(id, posting);
              items.push({ id, url, board: slug });
            }
          } catch (e) {
            failed = true;
            log(`${platform}:${slug} board failed: ${e.message}`);
          }
        }
        return items;
      },
      silent: (item) => !seen.has(item.board),
      wanted: inBoardSegment,
      // Not listed: gone from the board (404), unless a board failed to load, then it is only unknown (parked).
      fetchPage: async (id, url) => {
        if (postings.has(String(id))) return { status: 200, url, html: JSON.stringify(postings.get(String(id))) };
        return { status: failed ? 503 : 404, url };
      },
      parse: ({ html, board }) => {
        const j = drv.parse(JSON.parse(html), { company: companyOf.get(board) ?? board });
        j.company_slug = board;
        return Object.assign(j, classify(j));
      },
    });
  }
  return result;
}
