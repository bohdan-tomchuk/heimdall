// Djinni session for the Owner's inbox: a plain Django form login (email + password), then a cookie header for later requests.
// The session lasts weeks; sessionFor() logs in again only when a probe of the inbox says the saved cookie is dead.
import * as cheerio from 'cheerio';

const BASE = 'https://djinni.co';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

class Jar {
  cookies = new Map();
  absorb(res) { for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
}

// fetchFn is injectable for tests. -> cookie header string. Throws 'djinni: bad credentials' or 'djinni: login form changed'.
export async function login(email, password, fetchFn = fetch) {
  const jar = new Jar();
  const get = async (path, init = {}) => {
    const res = await fetchFn(BASE + path, { redirect: 'manual', ...init, headers: { 'User-Agent': UA, Cookie: jar.header(), ...init.headers }, signal: AbortSignal.timeout(30_000) });
    jar.absorb(res);
    return res;
  };
  const page = await get('/login');
  const token = cheerio.load(await page.text())('#signup input[name=csrfmiddlewaretoken]').attr('value');
  if (!token) throw new Error('djinni: login form changed');
  const res = await get('/login', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${BASE}/login`, Origin: BASE },
    body: new URLSearchParams({ csrfmiddlewaretoken: token, email, password }),
  });
  const back = res.headers.get('location') ?? '';
  if (res.status !== 302 || /\/login/.test(back) || !jar.cookies.has('sessionid')) throw new Error('djinni: bad credentials');
  return jar.header();
}

// Cookie still logged in? The inbox answers 200 only for a signed-in user (anonymous: 302 to /continue/).
export async function alive(cookie, fetchFn = fetch) {
  const res = await fetchFn(`${BASE}/my/inbox/`, { redirect: 'manual', headers: { 'User-Agent': UA, Cookie: cookie }, signal: AbortSignal.timeout(30_000) });
  return res.status === 200;
}

// store: {get() -> cookie|null, set(cookie)}. A dead or missing cookie triggers one login.
export async function sessionFor({ email, password, store, fetchFn = fetch }) {
  const saved = store.get();
  if (saved && await alive(saved, fetchFn)) return saved;
  const cookie = await login(email, password, fetchFn);
  store.set(cookie);
  return cookie;
}
