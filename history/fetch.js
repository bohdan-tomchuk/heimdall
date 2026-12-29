// Stage 1: store raw gzipped HTML of job pages in SQLite. No parsing here.
// Which IDs / URLs and what counts as a job page or a ban comes from src/sources/drivers/<SOURCE>.js.
// Resumable: IDs already stored as 200/404/299 are skipped. Never gives up on bans: pauses and retries.
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { RAW_DDL } from '../src/storage/store.js';
import { createFetcher, SEC, MIN, sleep } from '../src/sources/net.js';

const SOURCE = process.env.SOURCE ?? 'djinni';
const drv = await import(`../src/sources/drivers/${SOURCE}.js`);
const DB = process.env.DB ?? 'raw.db';
const CONCURRENCY = +(process.env.CONCURRENCY ?? 3);
const MAX_RATE = +(process.env.RATE ?? 1); // requests per second; ~10/s got the IP banned on Djinni during exploration

const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);

const db = new DatabaseSync(DB);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  ${RAW_DDL}`);
const insert = db.prepare('INSERT OR REPLACE INTO raw (source, id, status, url, html, fetched_at) VALUES (?, ?, ?, ?, ?, ?)');
const done = new Set(db.prepare('SELECT id FROM raw WHERE source = ? AND status IN (200, 404, 299)').all(SOURCE).map((r) => r.id));

const net = createFetcher(drv, { maxRate: MAX_RATE, log });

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
    const r = await net.get(id, urls[i]);
    if (r.status !== 404 || i === urls.length - 1) return save(id, r.status, r.url, r.html ?? null);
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
  log(`${drv.position()} | stored ${total} (+${n200} ok, +${n404} 404, ${nGaveUp} parked this run) | ${perSec.toFixed(2)}/s, limit ${net.rate().toFixed(2)}/s | ETA ~${eta}`);
}, MIN);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log(`${sig}, bye`); db.close(); process.exit(0); });

const what = await drv.init(db, { done, log, sleep });
log(`start ${SOURCE}: ${what}, ${done.size} already stored, ${CONCURRENCY} workers @ ${MAX_RATE}/s`);
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
clearInterval(progress);
log(`done: ${drv.doneMsg()}. Stored ${done.size} IDs.`);
db.close();
