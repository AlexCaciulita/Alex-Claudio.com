import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createApp } = require('../server');
const { missingPageTime, spamReason } = require('../server/spam');

// Runs the site with a stand-in Resend key and records every email it tries to send,
// so a test can tell a delivered letter from a dropped one.
async function withMailbox(run) {
  const sent = [];
  const realFetch = globalThis.fetch;
  const realKey = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = 'test-key';
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.resend.com/')) {
      sent.push(JSON.parse(init.body));
      return new Response('{"id":"test"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, init);
  };
  const server = createApp({ store: null }).listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (fields) => realFetch(`${origin}/api/submissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
  try {
    await run(post, sent);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = realKey;
  }
}

const couple = {
  'form-name': 'contact',
  company: '',
  website: '',
  names: 'Ana and Iulian',
  event_date: 'June 12, 2027',
  location: 'Woodinville',
  email: 'ana@example.com',
  hours: 'eight hours',
  care: 'The first look',
  t: '48211'
};
const BOT_TEXT = 'Sofia here, let us chat https://share.google/abc';

test('a real letter from the page is still emailed, without the hidden fields', async () => {
  await withMailbox(async (post, sent) => {
    const response = await post(couple);
    assert.equal(response.status, 200);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /Ana and Iulian/);
    assert.doesNotMatch(sent[0].text, /Website|48211|^t:/m);
  });
});

test('bot letters get the usual answer and no email goes out', async () => {
  await withMailbox(async (post, sent) => {
    const bots = [
      { ...couple, website: 'https://spam.example' },
      { ...couple, company: 'Acme' },
      { ...couple, t: '900' },
      { ...couple, names: BOT_TEXT, event_date: BOT_TEXT, location: BOT_TEXT, care: BOT_TEXT },
      { ...couple, names: 'Sofia', event_date: 'Sofia' }
    ];
    for (const fields of bots) {
      const response = await post(fields);
      assert.equal(response.status, 200, JSON.stringify(fields));
      assert.deepEqual(await response.json(), { ok: true });
    }
    assert.equal(sent.length, 0);
  });
});

test('a letter that skipped the page script is asked to reload and is not emailed', async () => {
  await withMailbox(async (post, sent) => {
    const { t, ...withoutTime } = couple;
    const response = await post(withoutTime);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /reload the page/);
    assert.equal(sent.length, 0);
  });
});

test('the wedding-show lead form keeps working without a page time', async () => {
  await withMailbox(async (post, sent) => {
    const response = await post({ 'form-name': 'wedding-show-lead', name: 'Maya Lee', email: 'maya@example.com' });
    assert.equal(response.status, 200);
    assert.equal(sent.length, 1);
  });
});

test('spam checks leave ordinary couples alone', () => {
  const ordinary = [
    { names: 'Ana and Iulian', event_date: 'June 12, 2027' },
    { names: 'Sam & Jo', event_date: 'sometime in 2028' },
    { names: 'Dr. Lee and Mr. Park', event_date: '9/25/2027', location: 'www.thevenue.com' },
    { names: 'Kim', event_date: 'Aug 2027', care: 'see https://pinterest.com/our-board' }
  ];
  for (const fields of ordinary) {
    assert.equal(spamReason('contact', { ...fields, t: '12000' }), null, JSON.stringify(fields));
    assert.equal(missingPageTime('contact', { ...fields, t: '12000' }), false);
  }
  assert.equal(missingPageTime('contact', { names: 'Ana' }), true);
  assert.equal(missingPageTime('contact', { names: 'Ana', t: 'abc' }), true);
  assert.equal(missingPageTime('wedding-show-lead', { name: 'Ana' }), false);
});
