// Correspondence Journal: Messages from any channel -> dropped (not job search) or logged, against a Card when one is known (statuses come later).
// Only job-search Messages are stored; every processed id is remembered in `seen` (id only) so nothing is classified twice.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { answerText } from '../card/llm.js';

export const JOURNAL_DDL = `CREATE TABLE IF NOT EXISTS messages (
  channel TEXT NOT NULL, ext_id TEXT NOT NULL, thread_id TEXT, direction TEXT NOT NULL, counterpart TEXT, subject TEXT, body TEXT,
  sent_at TEXT NOT NULL, link TEXT, card_source TEXT, card_id INTEGER, event TEXT, confidence TEXT, notion_page_id TEXT,
  PRIMARY KEY (channel, ext_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS seen (channel TEXT NOT NULL, ext_id TEXT NOT NULL, PRIMARY KEY (channel, ext_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mail_state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`;

const PROMPT = readFileSync(new URL('../../prompts/mail.md', import.meta.url), 'utf8');
const EVENTS = ['interview', 'test_task', 'offer', 'rejection', 'info', 'auto_reply', 'other'];
const CONFIDENCE = ['high', 'medium', 'low'];
const BODY_LIMIT = 3000;

// llm(prompt) -> raw CLI output. Throws on an unusable answer, so the Message is retried next pass.
export async function classifyMail(llm, m) {
  const fill = { direction: m.direction === 'out' ? 'sent by the owner' : 'received', counterpart: m.counterpart ?? '', subject: m.subject ?? '', body: (m.body ?? '').slice(0, BODY_LIMIT) };
  const prompt = PROMPT.replace(/\{\{(\w+)\}\}/g, (_, k) => fill[k]);
  let a;
  try { a = JSON.parse(answerText(await llm(prompt)).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw new Error('mail classifier: invalid JSON'); }
  if (typeof a?.job_related !== 'boolean') throw new Error('mail classifier: bad job_related');
  return {
    job_related: a.job_related,
    company: typeof a.company === 'string' && a.company.trim() ? a.company.trim() : null,
    event: EVENTS.includes(a.event) ? a.event : 'other',
    confidence: CONFIDENCE.includes(a.confidence) ? a.confidence : 'low',
  };
}

// Words that do not tell employers apart: «NineTwoThree Studio» and «NineTwoThree AI Studio» are one company.
const GENERIC = new Set(['ai', 'studio', 'studios', 'inc', 'llc', 'ltd', 'gmbh', 'corp', 'co', 'group', 'labs', 'lab', 'tech', 'technologies', 'technology', 'software', 'solutions', 'systems', 'digital', 'global', 'the']);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const tokens = (s) => new Set(norm(s).split(' ').filter((t) => t && !GENERIC.has(t)));
// Same employer: the distinctive words of one name all occur in the other.
const sameCompany = (a, b) => {
  const [x, y] = [tokens(a), tokens(b)];
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return [...small].every((t) => big.has(t));
};
const domainStem = (counterpart) => {
  const d = /@([\w.-]+)/.exec(counterpart ?? '')?.[1]?.toLowerCase().split('.').slice(-2, -1)[0] ?? '';
  return d.length >= 4 && !['gmail', 'outlook', 'hotmail', 'yahoo', 'icloud', 'djinni', 'linkedin'].includes(d) ? d : '';
};

// An existing Card of this employer, preferring one with an Application, then the newest. null when none.
function cardByCompany(app, company, counterpart) {
  const names = [company, domainStem(counterpart)].filter(Boolean);
  const rows = app.prepare(`SELECT j.source, j.id, j.company, j.date, a.source IS NOT NULL applied FROM cards c
    JOIN jobs j ON j.source = c.source AND j.id = c.id LEFT JOIN applications a ON a.source = c.source AND a.id = c.id
    WHERE c.message_id > 0 AND j.company IS NOT NULL`).all();
  const hits = rows.filter((r) => names.some((x) => sameCompany(r.company, x)));
  hits.sort((x, y) => y.applied - x.applied || String(y.date).localeCompare(String(x.date)));
  return hits[0] ? { source: hits[0].source, id: hits[0].id } : null;
}

// m: {channel, id, threadId, direction: 'in'|'out', counterpart, subject, body, sentAt (ISO), link, card?: {source, id} (exact Card), jobRelated?: true}
// -> 'duplicate' | 'dropped' | 'logged'. A Message of an already logged thread is logged too and keeps that thread's Card (none stays none).
// A Message of no known Card is logged without one: the Owner applied outside the bot, or a recruiter wrote first. No Card is invented.
export async function ingest(app, m, { llm }) {
  if (app.prepare('SELECT 1 FROM seen WHERE channel = ? AND ext_id = ?').get(m.channel, m.id)) return 'duplicate';
  const thread = m.threadId && app.prepare('SELECT card_source source, card_id id FROM messages WHERE channel = ? AND thread_id = ? LIMIT 1').get(m.channel, m.threadId);
  const c = await classifyMail(llm, m);
  if (m.jobRelated) c.job_related = true; // a channel that only carries job threads (Djinni inbox)
  let result = 'dropped';
  if (c.job_related || thread) {
    const known = m.card && app.prepare('SELECT 1 FROM cards WHERE source = ? AND id = ? AND message_id > 0').get(m.card.source, m.card.id) ? m.card : null;
    const card = (known ?? (thread ? (thread.source ? thread : null) : cardByCompany(app, c.company, m.counterpart))) ?? { source: null, id: null };
    app.prepare('INSERT INTO messages (channel, ext_id, thread_id, direction, counterpart, subject, body, sent_at, link, card_source, card_id, event, confidence) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(m.channel, m.id, m.threadId ?? null, m.direction, m.counterpart ?? null, m.subject ?? null, m.body ?? null, m.sentAt, m.link ?? null, card.source, card.id, c.event, c.confidence);
    result = 'logged';
  }
  app.prepare('INSERT INTO seen VALUES (?, ?)').run(m.channel, m.id);
  return result;
}
