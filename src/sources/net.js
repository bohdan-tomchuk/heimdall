// Polite fetching shared by the historical fetch.js and the live pass: one slot clock, one shared pause,
// backoff on rate limits / 5xx / network errors, 30-min polling during an IP ban. Never gives up on bans,
// unless giveUpAfter (ms) is set: then a request that would wait past it returns its last status (0 if none, 299 for a non-job 200) instead.
// Source specifics (what is a job page, what is a ban page) come from the driver.
export const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.8',
};
export const SEC = 1000, MIN = 60 * SEC;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function retryAfterMs(h) {
  if (!h) return null;
  const s = Number(h);
  const ms = Number.isFinite(s) ? s * SEC : Date.parse(h) - Date.now();
  return ms > 0 ? Math.min(ms + SEC, 2 * 60 * MIN) : null;
}

// A driver's own pace (drv.rate, requests/s) replaces maxRate.
export function createFetcher(drv, { maxRate: defaultRate = 1, log = console.log, giveUpAfter = Infinity } = {}) {
  const maxRate = drv.rate ?? defaultRate;
  let rate = maxRate, nextSlot = 0, pausedUntil = 0, lastOkAt = 0, blockStreak = 0, serverStreak = 0;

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

  // -> { status, url, html }: 200 job page, 404 no job, 299 200-but-not-a-job-page, other = parked (retry later).
  async function get(id, url, init = {}) {
    let blocks = 0, firstBlockAt = 0, last = 0;
    const deadline = Date.now() + giveUpAfter;
    for (;;) {
      if (Date.now() >= deadline || pausedUntil > deadline) {
        log(`give up ${url}: blocked or paused past ${Math.round(giveUpAfter / SEC)}s`);
        return { status: last === 200 ? 299 : last, url };
      }
      await slot();
      let res, html;
      try {
        res = await fetch(url, { ...init, headers: { ...HEADERS, ...init.headers }, signal: AbortSignal.timeout(30 * SEC) });
        html = await res.text();
      } catch (e) {
        pause(30 * SEC, `network error: ${e.cause?.code ?? e.name}`); // offline / DNS / timeout: poll every 30s
        continue;
      }
      const s = last = res.status;

      // IP ban (driver-specific page). Checking every 30 min until lifted.
      if (drv.isBanned(html)) {
        rate = Math.min(rate, 1);
        pause(30 * MIN, `IP BANNED: "${html.trim().slice(0, 200)}"`);
        continue;
      }
      if (s === 404) return { status: 404, url };
      if (s === 200 && drv.isJob(id, html)) {
        lastOkAt = Date.now();
        blockStreak = serverStreak = 0;
        rate = Math.min(maxRate, rate + 0.01); // creep back up after a slowdown
        return { status: 200, url: res.url, html };
      }
      if (s >= 500) {
        if (Date.now() >= pausedUntil) serverStreak++;
        pause(Math.min(10 * SEC * 2 ** (serverStreak - 1), 5 * MIN), `HTTP ${s}`);
        continue;
      }

      if (s === 200 && drv.isPermanentMiss(url)) return { status: 299, url: res.url, html };

      // 429 / 403 / captcha / unexpected 200: treat as rate limit.
      blocks++;
      firstBlockAt ||= Date.now();
      // Other IDs succeed but this one keeps failing -> it's this ID, not a ban. Park it; retried on next start.
      if (blocks >= 5 && lastOkAt > firstBlockAt) {
        log(`skip id ${id}: HTTP ${s} ${blocks}x while others succeed`);
        return { status: s === 200 ? 299 : s, url: res.url, html };
      }
      if (Date.now() >= pausedUntil) { // escalate once per pause, not once per worker
        blockStreak++;
        rate = Math.max(0.3, rate / 2);
      }
      const ra = retryAfterMs(res.headers.get('retry-after'));
      pause(ra ?? Math.min(MIN * 2 ** (blockStreak - 1), 30 * MIN), `HTTP ${s}${s === 200 ? ' (not a job page)' : ''}${ra ? ', Retry-After' : ''}`);
    }
  }

  return { get, rate: () => rate };
}
