// Stage 1: store raw gzipped HTML of job pages in SQLite. No parsing here.
// Which IDs / URLs and what counts as a job page or a ban comes from drivers/<SOURCE>.js.
// Resumable: IDs already stored as 200/404/299 are skipped. Never gives up on bans: pauses and retries.
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';

const SOURCE = process.env.SOURCE ?? 'djinni';
const drv = await import(`./drivers/${SOURCE}.js`);
const DB = process.env.DB ?? 'raw.db';
const CONCURRENCY = +(process.env.CONCURRENCY ?? 3);
const MAX_RATE = +(process.env.RATE ?? 1); // requests per second; ~10/s got the IP banned on Djinni during exploration

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.8',
};
const SEC = 1000, MIN = 60 * SEC;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);

const db = new DatabaseSync(DB);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS raw (
    source TEXT NOT NULL,
    id INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,  -- always 1 until live mode re-fetches changed pages
    status INTEGER NOT NULL,   -- 200 job page, 404 no job, 299 200-but-not-a-job-page, other = gave up (retried on next start)
    url TEXT,
    html BLOB,                 -- gzip
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (source, id, revision)
  ) WITHOUT ROWID`);
const insert = db.prepare('INSERT OR REPLACE INTO raw (source, id, status, url, html, fetched_at) VALUES (?, ?, ?, ?, ?, ?)');
const done = new Set(db.prepare('SELECT id FROM raw WHERE source = ? AND status IN (200, 404, 299)').all(SOURCE).map((r) => r.id));

// --- global pacing: one shared slot clock + one shared pause ---
let rate = MAX_RATE, nextSlot = 0, pausedUntil = 0, lastOkAt = 0;
let blockStreak = 0, serverStreak = 0;

async function slot() {
  for (;;) {
    const now = Date.now();
    if (now < pausedUntil) { await sleep(pausedUntil - now); continue; }
    if (now >= nextSlot) { nextSlot = Math.max(now, nextSlot) + SEC / rate; return; }
    await sleep(nextSlot - now);
  }
}

function pause(ms, reason) {
  if (Date.now() + ms <= pausedUntil + 5 * SEC) return; // already paused (other workers hit the same wall)
  pausedUntil = Date.now() + ms;
  log(`PAUSE ${Math.round(ms / SEC)}s — ${reason} (rate now ${rate.toFixed(2)}/s)`);
}

function retryAfterMs(h) {
  if (!h) return null;
  const s = Number(h);
  const ms = Number.isFinite(s) ? s * SEC : Date.parse(h) - Date.now();
  return ms > 0 ? Math.min(ms + SEC, 2 * 60 * MIN) : null;
}

// --- counters for the progress line ---
let n200 = 0, n404 = 0, nGaveUp = 0, lastLogDone = 0, lastLogAt = Date.now();

function save(id, status, url, html) {
  insert.run(SOURCE, id, status, url, html == null ? null : gzipSync(html), new Date().toISOString());
  if (status === 200 || status === 404 || status === 299) done.add(id);
  if (status === 200) n200++;
  else if (status === 404) n404++;
  else nGaveUp++;
  drv.onSaved(id, status);
}

// urls: tried in order, a 404 moves on to the next one (DOU: live page, then Wayback snapshot).
async function fetchOne({ id, urls }) {
  for (let i = 0; i < urls.length; i++) {
    const r = await fetchUrl(id, urls[i]);
    if (r !== 404 || i === urls.length - 1) return r === 404 ? save(id, 404, urls[i], null) : r;
  }
}

async function fetchUrl(id, url) {
  let blocks = 0, firstBlockAt = 0;
  for (;;) {
    await slot();
    let res, html;
    try {
      res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30 * SEC) });
      html = await res.text();
    } catch (e) {
      pause(30 * SEC, `network error: ${e.cause?.code ?? e.name}`); // offline / DNS / timeout: poll every 30s
      continue;
    }
    const s = res.status;

    // IP ban (driver-specific page). Checking every 30 min until lifted.
    if (drv.isBanned(html)) {
      rate = Math.min(rate, 1);
      pause(30 * MIN, `IP BANNED: "${html.trim()}"`);
      continue;
    }
    if (s === 404) return 404;
    if (s === 200 && drv.isJob(id, html)) {
      lastOkAt = Date.now();
      blockStreak = serverStreak = 0;
      rate = Math.min(MAX_RATE, rate + 0.01); // creep back up after a slowdown
      return save(id, 200, res.url, html);
    }
    if (s >= 500) {
      if (Date.now() >= pausedUntil) serverStreak++;
      pause(Math.min(10 * SEC * 2 ** (serverStreak - 1), 5 * MIN), `HTTP ${s}`);
      continue;
    }

    if (s === 200 && drv.isPermanentMiss(url)) return save(id, 299, res.url, html);

    // 429 / 403 / captcha / unexpected 200: treat as rate limit.
    blocks++;
    firstBlockAt ||= Date.now();
    // Other IDs succeed but this one keeps failing -> it's this ID, not a ban. Park it; retried on next start.
    if (blocks >= 5 && lastOkAt > firstBlockAt) {
      log(`skip id ${id}: HTTP ${s} ${blocks}x while others succeed`);
      return save(id, s === 200 ? 299 : s, res.url, html);
    }
    if (Date.now() >= pausedUntil) { // escalate once per pause, not once per worker
      blockStreak++;
      rate = Math.max(0.3, rate / 2);
    }
    const ra = retryAfterMs(res.headers.get('retry-after'));
    pause(ra ?? Math.min(MIN * 2 ** (blockStreak - 1), 30 * MIN), `HTTP ${s}${s === 200 ? ' (not a job page)' : ''}${ra ? ', Retry-After' : ''}`);
  }
}

let inflight = 0;
async function worker() {
  for (let t; (t = await drv.next({ inflight: () => inflight, sleep })) !== null; ) {
    inflight++;
    try { await fetchOne(t); } finally { inflight--; }
  }
}

const progress = setInterval(() => {
  const total = done.size;
  const perSec = (total - lastLogDone) / ((Date.now() - lastLogAt) / SEC);
  lastLogDone = total; lastLogAt = Date.now();
  const eta = perSec > 0 ? `${(drv.left() / perSec / 3600).toFixed(1)}h` : '—';
  log(`${drv.position()} | stored ${total} (+${n200} ok, +${n404} 404, ${nGaveUp} parked this run) | ${perSec.toFixed(2)}/s, limit ${rate.toFixed(2)}/s | ETA ~${eta}`);
}, MIN);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log(`${sig}, bye`); db.close(); process.exit(0); });

const what = await drv.init(db, { done, log, sleep });
log(`start ${SOURCE}: ${what}, ${done.size} already stored, ${CONCURRENCY} workers @ ${MAX_RATE}/s`);
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
clearInterval(progress);
log(`done: ${drv.doneMsg()}. Stored ${done.size} IDs.`);
db.close();
