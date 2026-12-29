import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/sources/live.js';
import { JOURNAL_DDL } from '../src/correspondence/journal.js';
import { toMessage, shouldSkipMail as shouldSkipFromGmail } from '../src/correspondence/gmail.js';
import { runMailPass, shouldSkipMail } from '../src/correspondence/mail.js';

function gmailMsg(id, { labelIds = ['INBOX'], headers = {}, body = 'Hello', snippet, internalDate = '1792400000000' } = {}) {
  return {
    id,
    threadId: `th-${id}`,
    internalDate,
    labelIds,
    ...(snippet !== undefined && { snippet }),
    payload: {
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      mimeType: 'text/plain',
      body: { data: Buffer.from(body).toString('base64url') },
    },
  };
}

function setupDb() {
  const app = new DatabaseSync(':memory:');
  initDb(app, new DatabaseSync(':memory:'));
  app.exec(JOURNAL_DDL);
  return app;
}

test('shouldSkipMail is exported from both mail.js and gmail.js', () => {
  A.equal(shouldSkipMail, shouldSkipFromGmail);
});

test('toMessage extracts List-Unsubscribe, Precedence, Auto-Submitted, and snippet for allowlisted messages', () => {
  const g = gmailMsg('ats-1', {
    headers: {
      From: 'Acme Recruiting <no-reply@mail.ashbyhq.com>',
      Subject: 'Update from Acme',
      'List-Unsubscribe': '<mailto:unsub@ashbyhq.com>',
      Precedence: 'bulk',
      'Auto-Submitted': 'auto-replied',
    },
    snippet: 'Thank you for your interest',
    body: 'Thank you for your interest in Acme.',
  });
  const m = toMessage(g);
  A.ok(m, 'ATS message must not be dropped by toMessage');
  A.equal(m.snippet, 'Thank you for your interest');
  A.deepEqual(m.headers, {
    'list-unsubscribe': '<mailto:unsub@ashbyhq.com>',
    precedence: 'bulk',
    'auto-submitted': 'auto-replied',
  });
});

test('marketing newsletter with List-Unsubscribe or Precedence bulk/list -> skipped (0 LLM calls)', async () => {
  const app = setupDb();
  const items = [
    gmailMsg('nl-1', {
      headers: { From: 'Digest <news@techdigest.io>', Subject: 'Weekly AI News #42', 'List-Unsubscribe': '<https://techdigest.io/u>' },
      snippet: 'Top 10 links of the week',
    }),
    gmailMsg('nl-2', {
      headers: { From: 'Updates <updates@saas.com>', Subject: 'Product updates for November', Precedence: 'bulk' },
      snippet: 'Check out our new dashboard features',
    }),
    gmailMsg('nl-3', {
      headers: { From: 'Community <list@forum.org>', Subject: 'Monthly community roundup', Precedence: 'list' },
      snippet: 'See what members built',
    }),
    gmailMsg('nl-4', {
      headers: { From: 'Courses <promo@academy.io>', Subject: 'Special offer: 50% off courses', 'List-Unsubscribe': '<mailto:u@academy.io>' },
      snippet: 'Exclusive offer valid for 24 hours',
    }),
    gmailMsg('nl-5', {
      headers: { From: 'ISP <info@isp.ua>', Subject: 'Технічні роботи на мережі', 'List-Unsubscribe': '<mailto:u@isp.ua>' },
      snippet: 'Планове обслуговування з 02:00 до 04:00',
    }),
    gmailMsg('nl-6', {
      headers: { From: 'Shop <info@shop.ua>', Subject: 'Залиште відгук про замовлення', 'List-Unsubscribe': '<mailto:u@shop.ua>' },
      snippet: 'Оцініть якість доставки',
    }),
  ];

  for (const g of items) {
    A.equal(shouldSkipMail(g), true, `expected skip for ${g.id}`);
    A.equal(toMessage(g), null, `expected toMessage null for ${g.id}`);
  }

  let llmCalls = 0;
  const gmail = { listSince: async () => items.map((x) => x.id), get: async (id) => items.find((x) => x.id === id) };
  const stats = await runMailPass({ app, gmail, llm: async () => { llmCalls++; return '{}'; } });
  A.equal(llmCalls, 0);
  A.equal(stats.skipped, items.length);
  A.equal(stats.logged, 0);
});

test('security, OTP, 2FA, billing, receipt, invoice, delivery noise -> skipped (0 LLM calls)', async () => {
  const app = setupDb();
  const subjects = [
    ['sec-1', 'security@accounts.google.com', 'Your verification code is 492011'],
    ['sec-2', 'noreply@github.com', 'Your GitHub OTP: 883920'],
    ['sec-3', 'auth@service.io', '2FA authentication code'],
    ['sec-4', 'noreply@bank.com', 'Password reset requested for your account'],
    ['sec-5', 'alerts@bank.com', 'New login alert from Chrome on macOS'],
    ['sec-6', 'noreply@monobank.ua', 'Код підтвердження входу: 7391'],
    ['bill-1', 'receipts@uber.com', 'Your Thursday evening trip receipt'],
    ['bill-2', 'billing@aws.amazon.com', 'Invoice #INV-2026-11 is ready'],
    ['bill-3', 'orders@store.com', 'Order confirmation #99281'],
    ['bill-4', 'statements@chase.com', 'Your monthly bank statement is ready'],
    ['bill-5', 'delivery@courier.com', 'Your delivery is on the way'],
    ['bill-6', 'shop@rozetka.com.ua', 'Чек про оплату замовлення №8421'],
    ['bill-7', 'pay@liqpay.ua', 'Квитанція №11920 про оплату'],
  ];

  const items = subjects.map(([id, from, subject]) =>
    gmailMsg(id, { headers: { From: from, Subject: subject }, body: 'Automated notification' }));

  for (const g of items) {
    A.equal(shouldSkipMail(g), true, `expected skip for ${g.id} (${g.payload.headers[1].value})`);
    A.equal(toMessage(g), null, `expected toMessage null for ${g.id}`);
  }

  let llmCalls = 0;
  const gmail = { listSince: async () => items.map((x) => x.id), get: async (id) => items.find((x) => x.id === id) };
  const stats = await runMailPass({ app, gmail, llm: async () => { llmCalls++; return '{}'; } });
  A.equal(llmCalls, 0);
  A.equal(stats.skipped, items.length);
});

test('ATS auto-reply with List-Unsubscribe (greenhouse.io, ashbyhq.com, djinni.co, etc.) -> NOT skipped (reaches LLM)', async () => {
  const app = setupDb();
  const items = [
    gmailMsg('ats-gh', {
      headers: {
        From: 'Acme <no-reply@greenhouse.io>',
        Subject: 'Thank you from Acme',
        'List-Unsubscribe': '<mailto:unsub@greenhouse.io>',
        Precedence: 'bulk',
        'Auto-Submitted': 'auto-generated',
      },
      snippet: 'We have received your submission and our team will review it soon.',
      internalDate: '1792400001000',
    }),
    gmailMsg('ats-ashby', {
      headers: {
        From: 'Beta Corp <no-reply@mail.ashbyhq.com>',
        Subject: 'Next steps with Beta Corp',
        'List-Unsubscribe': '<https://ashbyhq.com/unsub>',
      },
      snippet: 'Thanks for reaching out to Beta Corp.',
      internalDate: '1792400002000',
    }),
    gmailMsg('ats-djinni', {
      headers: {
        From: 'Djinni <noreply@notifications.djinni.co>',
        Subject: 'New message on Djinni',
        'List-Unsubscribe': '<https://djinni.co/unsub>',
      },
      snippet: 'Olena wrote to you',
      internalDate: '1792400003000',
    }),
  ];

  for (const g of items) {
    A.equal(shouldSkipMail(g), false, `ATS message ${g.id} must not be skipped`);
    A.ok(toMessage(g), `toMessage must preserve ATS message ${g.id}`);
  }

  let llmCalls = 0;
  const gmail = { listSince: async () => items.map((x) => x.id), get: async (id) => items.find((x) => x.id === id) };
  const llm = async () => {
    llmCalls++;
    return JSON.stringify({ job_related: true, company: 'Acme', event: 'auto_reply', confidence: 'high' });
  };
  const stats = await runMailPass({ app, gmail, llm });
  A.equal(llmCalls, items.length);
  A.equal(stats.skipped, 0);
  A.equal(stats.logged, items.length);
});

test('recruiter email with List-Unsubscribe or bulk header and hiring keywords -> NOT skipped (reaches LLM)', async () => {
  const app = setupDb();
  const items = [
    gmailMsg('kw-1', {
      headers: {
        From: 'Talent <talent@custom-company.io>',
        Subject: 'Interview invitation — Senior Fullstack',
        'List-Unsubscribe': '<mailto:unsub@custom-company.io>',
      },
      snippet: 'Please choose a time slot',
      internalDate: '1792400001000',
    }),
    gmailMsg('kw-2', {
      headers: {
        From: 'HR Team <hr@company.ua>',
        Subject: 'Співбесіда на позицію Node.js розробника',
        Precedence: 'bulk',
      },
      snippet: 'Будемо раді поспілкуватися',
      internalDate: '1792400002000',
    }),
    gmailMsg('kw-3', {
      headers: {
        From: 'Careers <careers@startup.dev>',
        Subject: 'Your Application at Startup',
        'List-Unsubscribe': '<https://startup.dev/unsub>',
        Precedence: 'list',
      },
      snippet: 'Thank you for applying',
      internalDate: '1792400003000',
    }),
    gmailMsg('kw-4', {
      headers: {
        From: 'Olena <olena@agency.io>',
        Subject: 'Quick update from Agency',
        'List-Unsubscribe': '<mailto:unsub@agency.io>',
      },
      snippet: 'Hi! Our recruiter reviewed your CV for the backend vacancy.',
      internalDate: '1792400004000',
    }),
  ];

  for (const g of items) {
    A.equal(shouldSkipMail(g), false, `keyword message ${g.id} must not be skipped`);
    A.ok(toMessage(g), `toMessage must preserve keyword message ${g.id}`);
  }

  let llmCalls = 0;
  const gmail = { listSince: async () => items.map((x) => x.id), get: async (id) => items.find((x) => x.id === id) };
  const llm = async () => {
    llmCalls++;
    return JSON.stringify({ job_related: true, company: 'CustomCo', event: 'interview', confidence: 'high' });
  };
  const stats = await runMailPass({ app, gmail, llm });
  A.equal(llmCalls, items.length);
  A.equal(stats.skipped, 0);
  A.equal(stats.logged, items.length);
});

test('normal personal recruiter email and edge-case legitimate subjects -> NOT skipped', async () => {
  const app = setupDb();
  const items = [
    gmailMsg('pers-1', {
      headers: { From: 'Anna <anna@acme.com>', Subject: 'Quick question about your availability' },
      body: 'Hi! Saw your GitHub profile and wanted to chat about working together.',
      internalDate: '1792400001000',
    }),
    gmailMsg('pers-2', {
      headers: { From: 'Bob <bob@consultancy.io>', Subject: 'Service Delivery Manager role at Acme' },
      body: 'Would you be interested in hearing more?',
      internalDate: '1792400002000',
    }),
    gmailMsg('pers-3', {
      headers: { From: 'Kate <kate@tech.ua>', Subject: 'Чек-лист підготовки до розмови' },
      body: 'Надсилаю деталі зустрічі.',
      internalDate: '1792400003000',
    }),
    gmailMsg('sent-1', {
      labelIds: ['SENT'],
      headers: { To: 'billing@acme.com', From: 'me@gmail.com', Subject: 'Re: Invoice and verification code' },
      body: 'Attached',
      internalDate: '1792400004000',
    }),
  ];

  for (const g of items) {
    A.equal(shouldSkipMail(g), false, `personal/sent message ${g.id} must not be skipped`);
    A.ok(toMessage(g), `toMessage must preserve message ${g.id}`);
  }

  let llmCalls = 0;
  const gmail = { listSince: async () => items.map((x) => x.id), get: async (id) => items.find((x) => x.id === id) };
  const llm = async () => {
    llmCalls++;
    return JSON.stringify({ job_related: true, company: 'Acme', event: 'info', confidence: 'high' });
  };
  const stats = await runMailPass({ app, gmail, llm });
  A.equal(llmCalls, items.length);
  A.equal(stats.skipped, 0);
  A.equal(stats.logged, items.length);
});

test('shouldSkipMail works directly on normalized Message objects with mixed-case headers', () => {
  A.equal(shouldSkipMail({
    direction: 'in',
    counterpart: 'news@brand.com',
    subject: 'Spring Sale',
    snippet: 'Save big today',
    headers: { 'List-Unsubscribe': '<mailto:unsub@brand.com>' },
  }), true);

  A.equal(shouldSkipMail({
    direction: 'in',
    counterpart: 'no-reply@lever.co',
    subject: 'Update',
    snippet: 'Thanks',
    headers: { 'List-Unsubscribe': '<mailto:unsub@lever.co>', Precedence: 'bulk' },
  }), false);

  A.equal(shouldSkipMail({
    direction: 'in',
    counterpart: 'hr@custom.co',
    subject: 'Тестове завдання — Frontend',
    snippet: '',
    headers: { Precedence: 'bulk' },
  }), false);

  A.equal(shouldSkipMail({
    direction: 'in',
    counterpart: 'noreply@bank.ua',
    subject: 'Receipt for your payment',
    snippet: 'Amount: 200 UAH',
    headers: {},
  }), true);
});
