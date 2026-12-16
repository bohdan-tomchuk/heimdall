// Gmail reader: read-only REST (scope gmail.readonly), OAuth refresh token from the environment. No dependencies.
const SKIP_LABELS = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'DRAFT', 'SPAM', 'TRASH']);

const JOB_PLATFORM_DOMAINS = [
  'djinni.co', 'dou.ua', 'linkedin.com', 'greenhouse.io', 'greenhouse-mail.io', 'lever.co',
  'ashbyhq.com', 'workday.com', 'myworkdayjobs.com', 'smartrecruiters.com', 'peopleforce.io',
  'bamboohr.com', 'recruitee.com', 'teamtailor.com', 'workable.com', 'breezy.hr',
  'wellfound.com', 'nofluffjobs.com', 'indeed.com', 'glassdoor.com', 'himalayas.app',
  'jobgether.com', 'hurma.work', 'talentlyft.com', 'icims.com', 'jobvite.com', 'breezy-mail.com',
];

const PROMO_OFFER_RE = /\b(?:special|exclusive|limited(?:[- ]time)?|promo(?:tional)?|discount|flash|welcome|bonus|trial|bundle|holiday|seasonal|introductory|best|great|amazing|black friday|cyber monday|weekend|claim your|redeem your|unlock your)\s+offers?\b/gi;
const REVIEW_REQUEST_RE = /(?<![\p{L}\p{N}])залиш(?:те|ити|іть)\s+відгук[\p{L}]*/giu;
const MAINTENANCE_RE = /(?<![\p{L}\p{N}])технічн(?:і\s+роботи|их\s+робіт|е\s+обслуговування)/giu;

const HIRING_KEYWORDS_RE = new RegExp([
  String.raw`\b(?:interview(?:s|ing|er|ers|ed)?|applications?|vacanc(?:y|ies)|candidates?|recruit(?:er|ers|ing|ment)|hiring|offers?|positions?|cv|resume|test\s+task|take-?home|coding\s+challenge|technical\s+(?:task|assignment|test|screen)|thank\s+you\s+for\s+applying|applying\s+(?:to|for))\b`,
  String.raw`(?<![\p{L}\p{N}])(?:вакансі[\p{L}]*|співбесід[\p{L}]*|інтерв['’ʼ]?ю|рекрут(?:ер|инг)[\p{L}]*|кандидат[\p{L}]*|офер[\p{L}]*|резюме(?![\p{L}\p{N}])|відгук[\p{L}]*|заявк[\p{L}]*|тестов(?:е|ого|ому|им)(?![\p{L}\p{N}])|технічн[\p{L}]*)`,
].join('|'), 'iu');

const NOISE_SUBJECT_RE = new RegExp([
  // Security / auth / OTP / 2FA / password / login alerts
  String.raw`\b(?:verification|security|auth(?:entication)?|login|sign[- ]?in|confirmation|one[- ]?time|2fa|mfa)\s+(?:code|pin|passcode|password|otp|token|link)\b`,
  String.raw`\b(?:otp|2fa|mfa|passcode)\b`,
  String.raw`\b(?:verify|confirm)\s+your\s+(?:email|e-mail|account|identity|login|sign[- ]?in|phone|device)\b`,
  String.raw`\bmagic\s+link\b`,
  String.raw`\b(?:password\s+reset|reset\s+(?:your\s+)?password|forgot\s+(?:your\s+)?password|change\s+(?:your\s+)?password|password\s+(?:changed|updated))\b`,
  String.raw`\b(?:login\s+alert|security\s+alert|account\s+alert|new\s+(?:sign[- ]?in|login)|unrecognized\s+(?:login|sign[- ]?in|device)|suspicious\s+(?:login|sign[- ]?in|activity)|sign[- ]?in\s+(?:attempt|from|detected)|logged\s+in\s+from)\b`,
  String.raw`(?<![\p{L}\p{N}])(?:код\s+(?:підтвердження|верифікації|безпеки|доступу|авторизації)|одноразов(?:ий|ого)\s+(?:пароль|код)|двофакторн[\p{L}]*)`,
  String.raw`(?<![\p{L}\p{N}])підтверд(?:іть|ити)\s+(?:email|пошту|електронн[\p{L}]*|акаунт|обліковий|вхід|номер)`,
  String.raw`(?<![\p{L}\p{N}])(?:скидання|скинути|відновлення|зміна|зміну)\s+парол[\p{L}]*`,
  String.raw`(?<![\p{L}\p{N}])(?:новий\s+вхід|підозріл[\p{L}]*\s+(?:вхід|активніст)|попередження\s+безпеки|сповіщення\s+(?:про\s+вхід|безпеки))`,
  // Billing / receipts / invoices / orders / statements / delivery
  String.raw`\b(?:receipt|invoice|tax\s+invoice|e-?receipt|payment\s+(?:confirmation|receipt|received|failed|declined|reminder|successful)|billing\s+(?:alert|notice|summary|statement)|refund\s+(?:issued|processed|confirmation)|your\s+refund|subscription\s+(?:renewed|expired|canceled|cancelled|confirmation)|auto-?renewal)\b`,
  String.raw`\b(?:order\s+(?:confirmation|confirmed|received|shipped|delivered|canceled|cancelled|summary|update|status)|order\s*[#№]\s*\w+|your\s+order|shipping\s+(?:confirmation|update|notification)|shipment\s+(?:notification|update)|tracking\s+number|package\s+delivered|has\s+been\s+delivered)\b`,
  String.raw`^(?:statement\b(?!\s+of\s+work))|\b(?:monthly|bank|account|billing|card|credit|financial|annual|quarterly|your)\s+statement\b|\bstatement\s+(?:is\s+ready|available)\b`,
  String.raw`\b(?:your|package|parcel|order|food|grocery|courier|scheduled|estimated|missed)?\s*delivery\b(?:\s+(?:confirmation|update|notification|alert|status|scheduled|complete|completed|attempt|failed|arriving|today|tomorrow|is\s+on|on\s+its)|$)|\b(?:out\s+for|ready\s+for|track\s+your)\s+delivery\b`,
  String.raw`(?<![\p{L}\p{N}])(?:чек(?![\p{L}\p{N}-])|квитанці[\p{L}]*|рахунок[- ]фактур[\p{L}]*|виписка\s+(?:по\s+рахунку|з\s+рахунку|банківська))`,
  String.raw`(?<![\p{L}\p{N}])(?:підтвердження\s+(?:оплати|замовлення|платежу)|успішна\s+оплата|оплата\s+(?:успішна|замовлення|підписки)|чек\s+про\s+оплату|ваше\s+замовлення|замовлення\s*[#№]\s*\w+|доставка\s+замовлення|посилка\s+(?:прибула|відправлена|доставлена)|трек[- ]?номер|товарно[- ]?транспортн[\p{L}]*\s+накладн[\p{L}]*)`,
].join('|'), 'iu');

function headerMap(msg) {
  if (Array.isArray(msg?.payload?.headers)) {
    return Object.fromEntries(msg.payload.headers.map((x) => [String(x.name).toLowerCase(), String(x.value ?? '')]));
  }
  const raw = msg?.headers;
  const out = {};
  if (raw && typeof raw === 'object') {
    const entries = Array.isArray(raw) ? raw.map((x) => [x.name, x.value]) : Object.entries(raw);
    for (const [k, v] of entries) {
      if (v != null) out[String(k).toLowerCase()] = String(v);
    }
  }
  if (msg?.listUnsubscribe != null && !out['list-unsubscribe']) out['list-unsubscribe'] = String(msg.listUnsubscribe);
  if (msg?.precedence != null && !out.precedence) out.precedence = String(msg.precedence);
  if (msg?.autoSubmitted != null && !out['auto-submitted']) out['auto-submitted'] = String(msg.autoSubmitted);
  return out;
}

function senderDomain(from) {
  const cleaned = String(from ?? '').replace(/"[^"]*"/g, ' ');
  const angle = /<[^<>@\s]+@([a-z0-9.-]+)>/i.exec(cleaned);
  const bare = /@([a-z0-9.-]+)/i.exec(cleaned);
  return (angle?.[1] ?? bare?.[1] ?? '').toLowerCase().replace(/\.+$/, '');
}

function isJobPlatform(domain) {
  return Boolean(domain) && JOB_PLATFORM_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** Deterministic pre-filter: returns true for obvious non-recruiting noise so it never reaches the LLM classifier. */
export function shouldSkipMail(msg) {
  if (!msg) return false;
  if (msg.labelIds?.some((l) => SKIP_LABELS.has(l))) return true;
  if (msg.direction === 'out' || msg.labelIds?.includes('SENT')) return false;

  const h = headerMap(msg);
  if (isJobPlatform(senderDomain(msg.from ?? msg.counterpart ?? h.from ?? ''))) return false;

  const subject = String(msg.subject ?? h.subject ?? '');
  const preview = String(msg.snippet || (msg.body ? String(msg.body).slice(0, 300) : ''));
  const cleaned = `${subject}\n${preview}`
    .replace(PROMO_OFFER_RE, ' ')
    .replace(REVIEW_REQUEST_RE, ' ')
    .replace(MAINTENANCE_RE, ' ');
  if (HIRING_KEYWORDS_RE.test(cleaned)) return false;

  if (h['list-unsubscribe']?.trim()) return true;
  if (/\b(?:bulk|list|junk)\b/i.test(h.precedence ?? '')) return true;
  if (NOISE_SUBJECT_RE.test(subject)) return true;

  return false;
}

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

// Gmail API message (format=full) -> Journal Message, or null for categories/noise the Owner never answers.
export function toMessage(g) {
  if (g.labelIds?.some((l) => SKIP_LABELS.has(l))) return null;
  const h = Object.fromEntries((g.payload?.headers ?? []).map((x) => [x.name.toLowerCase(), x.value]));
  const out = g.labelIds?.includes('SENT');
  const headers = {
    ...(h['list-unsubscribe'] && { 'list-unsubscribe': h['list-unsubscribe'] }),
    ...(h.precedence && { precedence: h.precedence }),
    ...(h['auto-submitted'] && { 'auto-submitted': h['auto-submitted'] }),
  };
  const msg = {
    channel: 'gmail', id: g.id, threadId: g.threadId, direction: out ? 'out' : 'in',
    counterpart: out ? h.to : h.from, subject: h.subject ?? '', body: bodyOf(g.payload ?? {}),
    snippet: g.snippet ?? '', headers,
    sentAt: new Date(+g.internalDate).toISOString(), link: `https://mail.google.com/mail/u/0/#all/${g.threadId}`,
  };
  if (!out && shouldSkipMail(msg)) return null;
  return msg;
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
