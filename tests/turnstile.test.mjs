import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createApp } = require('../server');
const { SITEVERIFY, turnstileKeys, verifyTurnstile } = require('../server/turnstile');

// Cloudflare's published test keys: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const KEYS = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };

const couple = {
  'form-name': 'contact', company: '', website: '', names: 'Ana and Iulian', event_date: 'June 12, 2027',
  email: 'ana@example.com', t: '48211'
};

// A stand-in for Cloudflare's siteverify that passes only the token "good", and a store that records saves.
async function withSite(env, run, { cloudflareDown = false } = {}) {
  const asked = [];
  const turnstileFetch = async (url, init) => {
    asked.push({ url, body: Object.fromEntries(init.body) });
    if (cloudflareDown) throw new Error('network down');
    const success = init.body.get('response') === 'good';
    return new Response(JSON.stringify(success ? { success } : { success, 'error-codes': ['invalid-input-response'] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const saved = [];
  const store = { insertInquiry: async (formName, data) => { saved.push(data); return '1'; }, recordAction: () => {} };
  const server = createApp({ env, store, turnstileFetch }).listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (fields) => fetch(`${origin}/api/submissions`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString()
  });
  try {
    await run({ origin, post, asked, saved });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('Turnstile stays off until both keys are set, and the site keeps taking letters', async () => {
  assert.equal(turnstileKeys({}), null);
  assert.equal(turnstileKeys({ TURNSTILE_SITE_KEY: 'x' }), null);
  assert.equal(turnstileKeys({ TURNSTILE_SECRET_KEY: 'y' }), null);
  await withSite({ TURNSTILE_SITE_KEY: KEYS.TURNSTILE_SITE_KEY }, async ({ origin, post, asked, saved }) => {
    assert.deepEqual(await (await fetch(`${origin}/api/form-config`)).json(), { turnstileSiteKey: null });
    assert.equal((await post(couple)).status, 200);
    assert.equal(asked.length, 0);
    assert.equal(saved.length, 1);
  });
});

test('with keys set, the page gets only the site key and a letter needs a Cloudflare pass', async () => {
  await withSite(KEYS, async ({ origin, post, asked, saved }) => {
    const config = await fetch(`${origin}/api/form-config`);
    assert.equal(config.headers.get('cache-control'), 'no-store');
    const text = await config.text();
    assert.deepEqual(JSON.parse(text), { turnstileSiteKey: KEYS.TURNSTILE_SITE_KEY });
    assert.ok(!text.includes(KEYS.TURNSTILE_SECRET_KEY));

    const passed = await post({ ...couple, 'cf-turnstile-response': 'good' });
    assert.equal(passed.status, 200);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]['cf-turnstile-response'], 'good');
    assert.equal(asked[0].url, SITEVERIFY);
    assert.equal(asked[0].body.secret, KEYS.TURNSTILE_SECRET_KEY);
    assert.equal(asked[0].body.response, 'good');

    for (const fields of [{ ...couple, 'cf-turnstile-response': 'bad' }, couple]) {
      const refused = await post(fields);
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).error, /reload/);
    }
    assert.equal(saved.length, 1);
  });
});

test('the wedding-show lead form is not asked for Turnstile', async () => {
  await withSite(KEYS, async ({ post, asked, saved }) => {
    const response = await post({ 'form-name': 'wedding-show-lead', name: 'Maya Lee', email: 'maya@example.com' });
    assert.equal(response.status, 200);
    assert.equal(asked.length, 0);
    assert.equal(saved.length, 1);
  });
});

test('if Cloudflare cannot be reached, the letter still goes through', async () => {
  await withSite(KEYS, async ({ post, saved }) => {
    const response = await post({ ...couple, 'cf-turnstile-response': 'good' });
    assert.equal(response.status, 200);
    assert.equal(saved.length, 1);
  }, { cloudflareDown: true });
});

test('a missing or oversized token fails without asking Cloudflare', async () => {
  let asked = 0;
  const fetchImpl = async () => { asked += 1; return new Response('{"success":true}'); };
  assert.equal(await verifyTurnstile({ secret: 's', token: '', fetchImpl }), 'fail');
  assert.equal(await verifyTurnstile({ secret: 's', token: 'x'.repeat(2049), fetchImpl }), 'fail');
  assert.equal(asked, 0);
  assert.equal(await verifyTurnstile({ secret: 's', token: 'ok', fetchImpl: async () => new Response('nope', { status: 500 }) }), 'unavailable');
});
