import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
const { createStore } = require('../server/admin/store');
const { createApp } = require('../server');
const { createIntake, fromOutlook } = require('../server/admin/sales-intake');
const { localDay } = require('../server/admin/analytics');
const { addDays } = require('../server/admin/work');
const zone = 'America/Los_Angeles',
  day = localDay(zone);
const stamp = (n) => addDays(day, n) + 'T19:00:00Z';
const data = {
  names: 'Rae & Kai',
  email: 'rae@example.test',
  event_date: addDays(day, 80),
  source: 'The Knot',
  message: 'We are doing a first look.',
  hours: '8'
};
const approve = (row) => ({
  version: row.version,
  to: row.email,
  subject: row.pending.subject,
  body: row.pending.body,
  approve: true
});
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sales-'));
  const env = {
    ADMIN_PASSWORD: 'test only! 234',
    RAILWAY_VOLUME_MOUNT_PATH: dir,
    SALES_INTAKE_KEY: 'a'.repeat(38)
  };
  const store = createStore(env);
  await store.ready();
  t.after(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, env };
}
test('reply, two follow-ups, no skipped overdue drafts and no timer reset on edits', async (t) => {
  const { store } = await setup(t);
  const id = await store.insertInquiry('contact', data);
  const get = async (n) => (await store.salesQueue(stamp(n)))[0];
  let r = await get(1);
  assert.equal(r.stage, 'reply');
  assert.match(r.pending.body, /4,500/);
  assert.match(r.pending.body, /first look/);
  await store.salesAction(id, 'save', { version: r.version, subject: 'Hello', body: 'Hello Rae!' }, stamp(1));
  await assert.rejects(store.salesAction(id, 'approve', approve(r), stamp(1)));
  r = await get(1);
  await store.salesAction(id, 'snooze', { version: r.version, days: 1 }, stamp(1));
  assert.equal((await get(1)).pending, null);
  assert.equal((await get(2)).pending.body, 'Hello Rae!');
  for (const [at, next, stage] of [
    [2, 4, 'follow'],
    [6, 11, 'follow'],
    [12, 20, 'closed']
  ]) {
    const before = await get(at);
    const claim = await store.salesAction(id, 'approve', approve(before), stamp(at));
    await assert.rejects(store.salesAction(id, 'approve', approve(before), stamp(at)));
    await store.salesResult(claim.idempotencyKey, true, stamp(at));
    if (stage === 'follow') {
      await store.updateInquiry(id, { tags: '["Check gallery"]' });
      assert.equal((await get(next - 1)).pending, null);
      assert.equal((await get(next - 1)).due, addDays(day, next));
    }
    assert.equal((await get(next)).stage, stage);
  }
  assert.equal((await get(20)).history.length, 3);
  assert.equal((await get(20)).reason, 'Sequence complete');
});
test('new inbound messages, dates, contracts, payments, decline and suppression invalidate approvals', async (t) => {
  const { store } = await setup(t);
  const id = await store.insertInquiry('contact', data);
  const current = async () => (await store.salesQueue()).find((r) => r.id === id);
  const orig = await current();
  await store.updateInquiry(id, { email: 'new@example.test' });
  await assert.rejects(store.salesAction(id, 'approve', approve(orig)));
  const second = await current();
  await store.recordWebReply('new@example.test', data.event_date, 'Updated plans', 'Website');
  await assert.rejects(store.salesAction(id, 'approve', approve(second)));
  assert.equal((await current()).history[0].body, 'Updated plans');
  const other = await store.createInquiry({
    names: 'Other couple',
    wedding_date: data.event_date,
    status: 'booked'
  });
  assert.equal((await current()).reason, 'Date booked');
  await store.updateInquiry(other.id, { status: 'not_booked' });
  await store.updateInquiry(id, { paid: 100 });
  assert.equal((await current()).pending, null);
  await store.updateInquiry(id, { paid: 0, wedding_date: day });
  assert.equal((await current()).pending, null);
  await store.updateInquiry(id, { wedding_date: data.event_date });
  const r = await current();
  await store.salesAction(id, 'received', { version: r.version, body: 'Please do not contact me' });
  assert.equal((await current()).reason, 'Do not contact');
  await store.insertInquiry('contact', { ...data, email: 'NEW@example.test' });
  assert.ok((await store.salesQueue()).every((r) => !r.pending));
});
test('import deduplicates, keeps dates separate, pauses historical replies and supports manual follow-ups', async (t) => {
  const { store } = await setup(t);
  const row = { ...data, external_id: 'abc', last_reply_on: day, reply_summary: '6 h', thread_id: 'thread' };
  const [a, b] = await store.importSales([row, row], { historical: true });
  assert.equal(a.result, 'created');
  assert.equal(b.result, 'duplicate');
  assert.equal((await store.salesQueue())[0].stage, 'waiting');
  const [c] = await store.importSales([{ ...row, external_id: 'different', event_date: addDays(day, 42) }]);
  assert.equal(c.result, 'created');
  const [d] = await store.importSales([{ ...row, external_id: 'update', message: 'New question' }]);
  assert.equal(d.result, 'linked');
  assert.equal(d.id, a.id);
  const get = async (n) => (await store.salesQueue(stamp(n))).find((r) => Number(r.id) === a.id);
  assert.equal((await get(1)).stage, 'reply');
  for (const n of [1, 3, 8]) {
    const r = await get(n);
    await store.salesAction(a.id, 'logged', { version: r.version, body: 'Sent from the portal' }, stamp(n));
  }
  assert.equal((await get(12)).reason, 'Sequence complete');
  await assert.rejects(
    store.importSales([{ ...data, names: 'Temp', email: 'test@example.test' }, { source: 'Unknown' }])
  );
  assert.equal((await store.salesQueue()).length, 2);
});
test('a timeout stays locked until checked, and a reply during handoff wins', async (t) => {
  const { store } = await setup(t);
  const id = await store.insertInquiry('contact', data);
  const current = async () => (await store.salesQueue())[0];
  const before = await current();
  const claim = await store.salesAction(id, 'approve', approve(before));
  await store.salesResult(claim.idempotencyKey, false);
  const check = await current();
  assert.equal(check.stage, 'check');
  await assert.rejects(store.salesAction(id, 'approve', approve(check)));
  await assert.rejects(store.salesAction(id, 'unsent', { version: check.version }));
  await store.salesAction(id, 'unsent', { version: check.version, checked: true });
  const retry = await current();
  assert.notEqual(retry.version, before.version);
  const next = await store.salesAction(id, 'approve', approve(retry));
  await store.importSales([{ ...data, message: 'One more thing', external_id: 'abc' }]);
  await store.salesResult(next.idempotencyKey, true);
  assert.equal((await current()).stage, 'reply');
  assert.equal((await current()).status, 'new');
});
test('dedicated Outlook folder is read-only, paginated, and replay safe', async (t) => {
  const { store, env } = await setup(t);
  const mail = {
    id: 'one',
    from: { emailAddress: { name: 'Avery', address: 'avery@member.theknot.com' } },
    subject: 'Avery sent you a new message',
    body: { contentType: 'text', content: 'Can you cover the ceremony? Wedding date: Sat 6/4/2033' }
  };
  assert.equal(fromOutlook(mail).event_date, '6/4/2033');
  assert.equal(fromOutlook({ ...mail, isDraft: true }), null);
  let calls = 0;
  const intake = createIntake(
    store,
    {
      ...env,
      SALES_GRAPH_MAILBOX: 'sales@example.test',
      SALES_GRAPH_FOLDER: 'leads',
      SALES_GRAPH_TENANT: 'tenant',
      SALES_GRAPH_CLIENT: 'client',
      SALES_GRAPH_SECRET: 'secret'
    },
    async (url, options) => {
      calls++;
      if (url.includes('login.microsoftonline.com')) return Response.json({ access_token: 'mock' });
      assert.ok(!options.method);
      if (url.endsWith('/next')) return Response.json({ value: [] });
      assert.match(url, /mailFolders\/leads\/messages/);
      return Response.json({ value: [mail], '@odata.nextLink': 'https://graph.microsoft.com/next' });
    }
  );
  await Promise.all([intake.sync(), intake.sync()]);
  assert.equal(calls, 3);
  await intake.sync();
  assert.equal(intake.state.outlook, 'Connected');
  assert.equal((await store.salesQueue()).length, 1);
});
test('HTTP requires session, CSRF and one exact review. Webhook and preview cannot send', async (t) => {
  const { store, env } = await setup(t),
    sent = [];
  const app = createApp({
    store,
    env,
    mailer: {
      ready: true,
      from: 'Studio',
      async send(m) {
        sent.push(m);
      }
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(base + '/admin/login', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: env.ADMIN_PASSWORD }).toString()
  });
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const csrf = /<meta name="csrf" content="([^"]+)">/.exec(
    await (await fetch(base + '/admin', { headers: { cookie } })).text()
  )[1];
  const post = (url, body, h = { cookie, 'X-CSRF-Token': csrf }) =>
    fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...h },
      body: JSON.stringify(body)
    });
  const inbound = { ...data, external_id: 'e1', approve: true, status: 'booked' };
  assert.equal((await post('/api/studio-inbound', inbound, {})).status, 401);
  assert.equal(
    (await post('/api/studio-inbound', inbound, { authorization: 'Bearer ' + env.SALES_INTAKE_KEY })).status,
    200
  );
  const queue = async () =>
    (await (await fetch(base + '/admin/api/sales', { headers: { cookie } })).json()).rows;
  const [row] = await queue();
  assert.equal(row.status, 'new');
  const path = '/admin/api/sales/' + row.id + '/';
  const dataOk = approve(row);
  assert.equal((await post(path + 'approve', dataOk, {})).status, 401);
  assert.equal((await post(path + 'approve', dataOk, { cookie })).status, 403);
  for (const altered of [
    { approve: false },
    { body: 'Different' },
    { to: 'other@example.test' },
    { subject: 'Different' },
    { version: 'stale' }
  ]) {
    assert.equal((await post(path + 'approve', { ...dataOk, ...altered })).status, 409);
  }
  assert.equal((await post(path + 'handoff', dataOk)).status, 200);
  assert.equal(sent.length, 0);
  const res = await Promise.all([post(path + 'approve', dataOk), post(path + 'approve', dataOk)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, row.email);
  assert.equal(sent[0].text, row.pending.body);
  assert.equal((await queue())[0].stage, 'waiting');
});

test('wedding portraits keep wedding coverage, true portrait-only requests do not get a wedding quote', async (t) => {
  const { store } = await setup(t);
  await store.insertInquiry('contact', {
    ...data,
    message: 'Can we fit a first look and a few sunset portraits into eight hours?'
  });
  await store.insertInquiry('contact', {
    ...data,
    email: 'other@example.test',
    message: 'Family portraits only please.'
  });
  const [session, wedding] = await store.salesQueue();
  assert.match(wedding.pending.subject, /wedding photography/);
  assert.match(wedding.pending.body, /4,500/);
  assert.match(session.pending.subject, /portrait session/);
  assert.doesNotMatch(session.pending.body, /4,500/);
});

test('call, quote, pause, resume and loss invalidate previous approvals', async (t) => {
  const { store } = await setup(t);
  const id = await store.insertInquiry('contact', data);
  const get = async () => (await store.salesQueue())[0];
  const initial = await get();
  for (const action of ['called', 'quoted', 'pause']) {
    await store.salesAction(id, action, { version: (await get()).version });
  }
  const r = await get();
  assert.ok(r.called && r.quoted && r.stage === 'paused' && !r.pending);
  await store.salesAction(id, 'resume', { version: r.version });
  await assert.rejects(store.salesAction(id, 'approve', approve(initial)));
  const resumed = await get();
  assert.equal(resumed.stage, 'reply');
  await store.salesAction(id, 'close', { version: resumed.version, reason: 'Budget' });
  assert.equal((await get()).lost, 'Budget');
  await assert.rejects(store.salesAction(id, 'approve', approve(resumed)));
});

test('contracts block sales, and a stop request also suppresses a booked reminder', async (t) => {
  const { store, env } = await setup(t);
  const id = await store.insertInquiry('contact', data);
  const initial = (await store.salesQueue())[0];
  const raw = new (require('node:sqlite').DatabaseSync)(join(env.RAILWAY_VOLUME_MOUNT_PATH, 'studio.sqlite'));
  try {
    raw.prepare("INSERT INTO contracts(inquiry_id,token,status) VALUES(?,?,'sent')").run(id, 'sample-contract');
    await assert.rejects(store.salesAction(id, 'approve', approve(initial)));
    assert.equal((await store.salesQueue())[0].reason, 'Contract sent');
    raw.exec("UPDATE contracts SET status='signed'");
    assert.equal((await store.salesQueue())[0].reason, 'Signed');
  } finally {
    raw.close();
  }
  await store.updateInquiry(id, { status: 'booked', wedding_date: addDays(day, 56) });
  assert.equal((await store.reminders()).due.length, 1);
  await store.importSales([
    { ...data, external_id: 'opt', event_date: addDays(day, 56), message: 'Please do not contact us.' }
  ]);
  assert.equal((await store.reminders()).due.length, 0);
});

test('an old imported thread never replaces a newer client reply', async (t) => {
  const { store } = await setup(t);
  await store.importSales([{ ...data, external_id: 'new', message: 'New request' }]);
  await store.importSales(
    [
      {
        ...data,
        external_id: 'old',
        message: 'Previous request',
        received_at: stamp(-7),
        last_reply_on: addDays(day, -5)
      }
    ],
    { historical: true }
  );
  const [r] = await store.salesQueue();
  assert.equal(r.stage, 'reply');
  assert.equal(r.history.find((m) => m.state === 'received').body, 'New request');
  assert.equal(r.history.find((m) => m.state === 'history').body, 'Previous request');
});

test('the first sales migration takes one readable copy of the existing studio before changes', async (t) => {
  const { store, env } = await setup(t);
  await store.insertInquiry('contact', data);
  await store.close();
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(join(env.RAILWAY_VOLUME_MOUNT_PATH, 'studio.sqlite'));
  db.exec('DROP TABLE sales');
  db.close();
  const folder = join(env.RAILWAY_VOLUME_MOUNT_PATH, 'backups', 'studio');
  for (let i = 0; i < 2; i++) {
    const upgraded = createStore(env);
    await upgraded.ready();
    assert.equal((await upgraded.salesQueue()).length, 1);
    await upgraded.close();
    const files = readdirSync(folder).filter((name) => name.startsWith('before-sales-'));
    assert.equal(files.length, 1);
    const saved = new DatabaseSync(join(folder, files[0]), { readOnly: true });
    assert.equal(saved.prepare('SELECT names FROM inquiries').get().names, data.names);
    assert.equal(saved.prepare("SELECT 1 FROM sqlite_master WHERE name='sales'").get(), undefined);
    saved.close();
  }
});
