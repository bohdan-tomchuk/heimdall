// Gmail reader: read-only REST (scope gmail.readonly), OAuth refresh token from the environment. No dependencies.
const SKIP_LABELS = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'DRAFT', 'SPAM', 'TRASH']);

const b64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const stripHtml = (h) => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

function bodyOf(part) {
  const walk = (p) => [p, ...(p.parts ?? []).flatMap(walk)];
  const parts = walk(part).filter((p) => p.body?.data);
  const plain = parts.find((p) => p.mimeType === 'text/plain');
  if (plain) return b64(plain.body.data).trim();
  const html = parts.find((p) => p.mimeType === 'text/html');
  return html ? stripHtml(b64(html.body.data)) : '';
}

// Gmail API message (format=full) -> Journal Message, or null for categories the Owner never answers.
export function toMessage(g) {
  if (g.labelIds?.some((l) => SKIP_LABELS.has(l))) return null;
  const h = Object.fromEntries((g.payload?.headers ?? []).map((x) => [x.name.toLowerCase(), x.value]));
  const out = g.labelIds?.includes('SENT');
  if (!out && h['list-unsubscribe']) return null; // bulk mail (newsletters, notifications): a recruiter's own message carries no unsubscribe link
  return {
    channel: 'gmail', id: g.id, threadId: g.threadId, direction: out ? 'out' : 'in',
    counterpart: out ? h.to : h.from, subject: h.subject ?? '', body: bodyOf(g.payload ?? {}),
    sentAt: new Date(+g.internalDate).toISOString(), link: `https://mail.google.com/mail/u/0/#all/${g.threadId}`,
  };
}

export function gmailClient({ clientId, clientSecret, refreshToken }) {
  let token = null, expires = 0;
  const auth = async () => {
    if (token && Date.now() < expires) return token;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`gmail auth ${res.status}: ${j.error ?? 'no body'}`);
    token = j.access_token; expires = Date.now() + (j.expires_in - 60) * 1000;
    return token;
  };
  // Quota is per minute: a small gap between calls, and a wait-and-retry when Gmail still says rateLimitExceeded (403/429).
  const api = async (path, params = {}, attempt = 0) => {
    await new Promise((r) => setTimeout(r, 120));
    const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${await auth()}` }, signal: AbortSignal.timeout(30_000),
    });
    if ((res.status === 403 || res.status === 429) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 20_000 * (attempt + 1)));
      return api(path, params, attempt + 1);
    }
    if (!res.ok) throw new Error(`gmail ${res.status}`);
    return res.json();
  };
  return {
    // Ids of mail after `epochSec` (inbox and sent, no spam/trash), oldest handled by the caller.
    async listSince(epochSec) {
      const ids = []; let pageToken;
      do {
        const j = await api('messages', { q: `after:${epochSec} -in:spam -in:trash -category:promotions -category:social -category:forums`, maxResults: '100', ...(pageToken && { pageToken }) });
        ids.push(...(j.messages ?? []).map((m) => m.id)); pageToken = j.nextPageToken;
      } while (pageToken);
      return ids;
    },
    get: (id) => api(`messages/${id}`, { format: 'full' }),
  };
}
