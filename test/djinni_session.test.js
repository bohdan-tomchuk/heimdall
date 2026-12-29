import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { login, alive, sessionFor } from '../src/correspondence/djinni_session.js';

const res = (status, { body = '', headers = {}, cookies = [] } = {}) => ({
  status, text: async () => body,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null, getSetCookie: () => cookies },
});
const FORM = "<form id='signup'><input type='hidden' name='csrfmiddlewaretoken' value='TOK' /></form>";

function fakeDjinni({ good = true } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/login') && !init.method) return res(200, { body: FORM, cookies: ['csrftoken=C1; Path=/'] });
    if (url.endsWith('/login')) return good
      ? res(302, { headers: { location: '/my/' }, cookies: ['sessionid=S1; HttpOnly'] })
      : res(302, { headers: { location: '/login' } });
    if (url.endsWith('/my/inbox/')) return res(/sessionid=S1/.test(init.headers.Cookie) ? 200 : 302);
  };
  return { fn, calls };
}

test('login posts the form with the CSRF token and returns the session cookie header', async () => {
  const d = fakeDjinni();
  const cookie = await login('me@x.com', 'pw', d.fn);
  A.match(cookie, /sessionid=S1/);
  const post = d.calls.find((c) => c.init.method === 'POST');
  A.equal(post.init.body.get('csrfmiddlewaretoken'), 'TOK');
  A.equal(post.init.body.get('email'), 'me@x.com');
  A.match(post.init.headers.Cookie, /csrftoken=C1/);
});

test('wrong credentials throw; a changed form throws a different error', async () => {
  await A.rejects(login('me@x.com', 'bad', fakeDjinni({ good: false }).fn), /bad credentials/);
  await A.rejects(login('a', 'b', async () => res(200, { body: '<html></html>' })), /form changed/);
});

test('alive tells a signed-in cookie from a dead one; sessionFor logs in only when needed', async () => {
  const d = fakeDjinni();
  A.equal(await alive('sessionid=S1', d.fn), true);
  A.equal(await alive('sessionid=OLD', d.fn), false);
  let saved = 'sessionid=OLD';
  const store = { get: () => saved, set: (c) => { saved = c; } };
  A.match(await sessionFor({ email: 'e', password: 'p', store, fetchFn: d.fn }), /S1/);
  const loginsBefore = d.calls.filter((c) => c.init.method === 'POST').length;
  await sessionFor({ email: 'e', password: 'p', store, fetchFn: d.fn }); // saved cookie is alive now
  A.equal(d.calls.filter((c) => c.init.method === 'POST').length, loginsBefore);
});
