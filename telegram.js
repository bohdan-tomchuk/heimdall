// Thin Telegram Bot API client over fetch. Throws on any non-ok reply so the caller leaves the Card unsent.
async function call(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json().catch(() => ({}));
  return { res, j };
}

const failure = ({ res, j }) => new Error(`telegram ${res.status}: ${j.description ?? 'no body'}`);

export async function sendMessage(token, chatId, text, extra = {}) {
  const r = await call(token, 'sendMessage', { chat_id: chatId, text, ...extra });
  if (!r.res.ok || !r.j.ok) throw failure(r);
  return r.j.result;
}

// Editing a Card to the text it already has is a no-op, not an error (a crash between edit and state update repeats the edit).
export async function editMessageText(token, chatId, messageId, text) {
  const r = await call(token, 'editMessageText', { chat_id: chatId, message_id: messageId, text });
  if (!r.res.ok || !r.j.ok) {
    if (/message is not modified/.test(r.j.description ?? '')) return null;
    throw failure(r);
  }
  return r.j.result;
}
