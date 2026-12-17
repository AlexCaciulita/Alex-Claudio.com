import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { createApp } = require('../server');
const { createStore } = require('../server/admin/store');
const { priceList, pricePackage, readChoice, readPrices, usualPrices } = require('../server/guide');

const PASSWORD = 'correct horse battery staple';
const P = priceList();

async function withSite(options, run) {
  const server = createApp(options).listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function signIn(origin) {
  const response = await fetch(`${origin}/admin/login`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: PASSWORD }).toString()
  });
  assert.equal(response.status, 303);
  const cookie = response.headers.getSetCookie()[0].split(';')[0];
  const page = await fetch(`${origin}/admin`, { headers: { cookie } });
  const csrf = /<meta name="csrf" content="([^"]+)">/.exec(await page.text())[1];
  return { cookie, csrf };
}

test('the server prices every package the way the guide page does', () => {
  // The page's own formula: hours, then the second photographer, engagement session and album.
  const pageTotal = ({ hours, session, album, second }) => (hours < P.pricedFromHours ? P.sixHours : P.pricedFrom + (hours - P.pricedFromHours) * P.perHour)
    + (hours >= P.secondFromHours && second ? P.secondPhotographer : 0)
    + (session ? P.session : 0) + (album ? P.albums[album] : 0);
  for (let hours = P.baseHours; hours <= P.maxHours; hours += 1) {
    for (const session of [false, true]) {
      for (const album of ['', ...Object.keys(P.albums)]) {
        for (const second of [true, false]) {
          const { choice, error } = readChoice({ hours, session, album, second });
          assert.equal(error, undefined);
          assert.equal(pricePackage(choice).total, pageTotal({ hours, session, album, second }), JSON.stringify(choice));
        }
      }
    }
  }
  assert.equal(pricePackage(readChoice({ hours: 6 }).choice).collection, 'Essential');
  assert.equal(pricePackage(readChoice({ hours: 8, album: '10' }).choice).collection, 'Signature');
  assert.equal(pricePackage(readChoice({ hours: 10, session: true, album: '12' }).choice).collection, 'Heirloom');
  assert.equal(pricePackage(readChoice({ hours: 8, album: '10', second: true }).choice).collection, '');
  assert.equal(pricePackage(readChoice({ hours: 8, album: '10', second: true }).choice).total, 6200);
  assert.equal(pricePackage(readChoice({ hours: 10, session: true, album: '12', second: true }).choice).total, 8000);
  assert.equal(pricePackage(readChoice({ hours: 7, second: true }).choice).total, 4000, 'no second photographer under eight hours');

  for (const bad of [{}, { hours: 5 }, { hours: 13 }, { hours: 8.5 }, { hours: 8, album: '16' }, { hours: 8, session: 'yes' }, [8]]) {
    assert.ok(readChoice(bad).error, JSON.stringify(bad));
  }
  assert.equal(readChoice({ hours: 8, window: '<script>' }).choice.window, '');
  assert.equal(readChoice({ hours: 8, window: '1 to 9 pm' }).choice.window, '1 to 9 pm');
});

test('more coverage or another extra always costs more, whatever the starting package', () => {
  // Every package the guide can build, then every pair where one gives at least as much as the other.
  const rank = { '': 0, ...Object.fromEntries(Object.keys(P.albums).map((size, index) => [size, index + 1])) };
  const all = [];
  for (let hours = P.baseHours; hours <= P.maxHours; hours += 1) {
    for (const second of hours >= P.secondFromHours ? [false, true] : [false]) {
      for (const session of [false, true]) {
        for (const album of Object.keys(rank)) all.push({ hours, second, session, album, total: pricePackage(readChoice({ hours, second, session, album }).choice).total });
      }
    }
  }
  assert.equal(all.length, 72);
  const overlaps = [];
  for (const a of all) {
    for (const b of all) {
      const asMuch = b.hours >= a.hours && b.second >= a.second && b.session >= a.session && rank[b.album] >= rank[a.album];
      if (a !== b && asMuch && b.total <= a.total) overlaps.push(`${JSON.stringify(b)} costs no more than ${JSON.stringify(a)}`);
    }
  }
  assert.deepEqual(overlaps, []);
});

test('a couple’s guide link sends their package to the inquiry they already sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-links-'));
  const store = createStore({ RAILWAY_VOLUME_MOUNT_PATH: dir });
  try {
    await store.ready();
    const id = await store.insertInquiry('contact', {
      names: 'Sam and Riley', email: 'sam@example.com', event_date: 'June 5, 2027', location: 'Woodinville', hours: 'eight hours', message: 'Hi Alex!'
    });

    await withSite({ env: { ADMIN_PASSWORD: PASSWORD }, store }, async (origin) => {
      const anonymous = await fetch(`${origin}/admin/api/inquiries/${id}/guide-link`, { method: 'POST' });
      assert.equal(anonymous.status, 401);

      const { cookie, csrf } = await signIn(origin);
      const makeLink = () => fetch(`${origin}/admin/api/inquiries/${id}/guide-link`, { method: 'POST', headers: { cookie, 'X-CSRF-Token': csrf } });
      const first = await (await makeLink()).json();
      assert.match(first.code, /^[A-Za-z0-9_-]{24}$/);
      assert.equal(first.path, `/guide/?for=${first.code}`);
      assert.equal((await (await makeLink()).json()).code, first.code, 'one link per couple');
      const code = first.code;

      const lookup = async (value) => fetch(`${origin}/api/guide/${value}`);
      const couple = await lookup(code);
      assert.equal(couple.headers.get('cache-control'), 'no-store');
      const plain = { names: 'Sam and Riley', date: 'June 5, 2027', location: 'Woodinville', note: '', start: '', prices: usualPrices(), heldUntil: '', expired: false };
      assert.deepEqual(await couple.json(), { ...plain, sent: false });
      assert.equal((await lookup('A'.repeat(24))).status, 404);
      assert.equal((await lookup('not-a-code')).status, 404);

      const send = (body) => fetch(`${origin}/api/guide/${code}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      const sent = await send({ hours: 8, album: '10', session: false, second: false, notes: 'Rehearsal dinner too', window: '1 to 9 pm', total: 1 });
      assert.equal(sent.status, 200);
      assert.deepEqual(await sent.json(), { ok: true, total: 5200, collection: 'Signature' });

      let found = await store.getInquiry(id);
      assert.equal(found.inquiry.names, 'Sam and Riley');
      assert.equal(found.inquiry.message, 'Hi Alex!', 'their first letter is kept');
      assert.equal(found.inquiry.hours, 'eight hours');
      assert.equal(found.inquiry.price, 5200, 'the agreed price follows the package, not the browser');
      assert.match(found.inquiry.fields.package, /^Wedding day, 8 hours: \$4,500\n10 × 10 in leather album: \$700\nEstimated total: \$5,200 \(the Signature collection\)\nCoverage window: 1 to 9 pm\n\nAnything else: Rehearsal dinner too$/);
      assert.match(found.notes[0].body, /^Sent a package from the pricing guide\.\n/);
      assert.ok(found.guide.sent_at);
      assert.deepEqual(await (await lookup(code)).json(), { ...plain, sent: true });

      // A changed package replaces the last one, and the price follows it while Alex hasn't set one by hand.
      assert.equal((await send({ hours: 10, session: true, album: '12', second: true })).status, 200);
      found = await store.getInquiry(id);
      assert.equal(found.inquiry.price, 8000);
      assert.equal(found.inquiry.hours, 'ten hours');
      assert.match(found.inquiry.fields.package, /Second photographer: \$1,000/);
      assert.equal(found.notes.length, 2);

      // The six-hour package now has its own price even without custom terms.
      const six = await send({ hours: 6 });
      assert.equal(six.status, 200);
      assert.deepEqual(await six.json(), { ok: true, total: 3500, collection: 'Essential' });
      found = await store.getInquiry(id);
      assert.equal(found.inquiry.price, 3500);
      assert.equal(found.inquiry.hours, 'six hours');
      assert.match(found.inquiry.fields.package, /^Wedding day, 6 hours: \$3,500\nEstimated total: \$3,500 \(the Essential collection\)$/);
      assert.doesNotMatch(found.inquiry.fields.package, /4,000|\$0/);
      assert.equal((await send({ hours: 10, session: true, album: '12', second: true })).status, 200);
      assert.equal((await store.getInquiry(id)).inquiry.price, 8000, 'the next priced package sets the price again');

      await store.updateInquiry(id, { price: 6000 });
      assert.equal((await send({ hours: 6 })).status, 200);
      assert.equal((await store.getInquiry(id)).inquiry.price, 6000, 'a six-hour package leaves a price set by hand');
      assert.equal((await send({ hours: 8 })).status, 200);
      found = await store.getInquiry(id);
      assert.equal(found.inquiry.price, 6000, 'a price set by hand stays');
      assert.match(found.inquiry.fields.package, /Estimated total: \$4,500/);

      const refused = await send({ hours: 20 });
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).error, /six and twelve hours/);

      assert.equal((await store.listInquiries()).length, 1, 'no second inquiry for the same couple');
    });
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a couple’s own prices are checked whole dollar by whole dollar', () => {
  const usual = usualPrices();
  assert.deepEqual(usual, { sixHours: 3500, sevenHours: P.pricedFrom, perHour: P.perHour, secondPhotographer: P.secondPhotographer, session: P.session, album10: P.albums['10'], album12: P.albums['12'] });
  assert.deepEqual(readPrices({ ...usual, sevenHours: '4,000', session: 0 }).prices, { ...usual, sevenHours: 4000, session: 0 });
  assert.equal(readPrices({ ...usual, sixHours: '' }).prices.sixHours, null);
  assert.equal(readPrices({ ...usual, sixHours: '$3,800' }).prices.sixHours, 3800);
  for (const bad of [{}, { ...usual, sevenHours: 50 }, { ...usual, sixHours: 50 }, { ...usual, sixHours: P.pricedFrom }, { ...usual, perHour: 450.5 },
    { ...usual, session: -1 }, { ...usual, album12: 200000 }, { ...usual, album10: '' }]) {
    assert.ok(readPrices(bad).error, JSON.stringify(bad));
  }
  const own = { sixHours: null, sevenHours: 4000, perHour: 400, secondPhotographer: 800, session: 0, album10: 600, album12: 800 };
  const priced = pricePackage(readChoice({ hours: 9, session: true, album: '12', second: true }).choice, own);
  assert.equal(priced.total, 4000 + 2 * 400 + 800 + 0 + 800);
  assert.match(priced.summary, /Engagement session: included/);
  assert.equal(pricePackage(readChoice({ hours: 6 }).choice, own).total, null);
  assert.equal(pricePackage(readChoice({ hours: 6, album: '10' }).choice, { ...own, sixHours: 3500 }).total, 3500 + 600);
});

test('Alex makes a pricing link with a couple’s names, date, note and own prices', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-links-'));
  const store = createStore({ RAILWAY_VOLUME_MOUNT_PATH: dir });
  const held = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const own = { sixHours: 3750, sevenHours: 4000, perHour: 400, secondPhotographer: 800, session: 0, album10: 700, album12: 900 };
  try {
    await store.ready();
    await withSite({ env: { ADMIN_PASSWORD: PASSWORD }, store }, async (origin) => {
      const body = {
        couple: { names: 'Jo & Max', email: 'jo@example.com', wedding_date: '2027-08-14', location: 'Leavenworth' },
        prices: own, note: 'So good to meet you at the show.', start: 'signature', held_until: held
      };
      const anonymous = await fetch(`${origin}/admin/api/guide-links`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(anonymous.status, 401);

      const { cookie, csrf } = await signIn(origin);
      const studio = (route, method = 'GET', payload) => fetch(`${origin}/admin/api${route}`, {
        method, headers: { cookie, 'X-CSRF-Token': csrf, ...(payload ? { 'Content-Type': 'application/json' } : {}) }, body: payload ? JSON.stringify(payload) : undefined
      });
      assert.deepEqual((await (await studio('/guide-prices')).json()).usual, usualPrices());

      const made = await studio('/guide-links', 'POST', body);
      assert.equal(made.status, 201);
      const { inquiry_id: id, link } = await made.json();
      assert.match(link.code, /^[A-Za-z0-9_-]{24}$/);
      assert.deepEqual(link.prices, own);
      const { inquiry } = await store.getInquiry(id);
      assert.equal(inquiry.names, 'Jo & Max');
      assert.equal(inquiry.wedding_date, '2027-08-14');
      assert.equal(inquiry.source, 'Pricing link');

      // Alex's own look from the studio doesn't count as the couple opening it.
      const look = await (await fetch(`${origin}/api/guide/${link.code}?preview=1`)).json();
      assert.deepEqual(look, {
        names: 'Jo & Max', sent: false, date: 'August 14, 2027', location: 'Leavenworth', note: 'So good to meet you at the show.',
        start: 'signature', prices: own, heldUntil: new Date(`${held}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }), expired: false
      });
      assert.equal((await (await studio(`/inquiries/${id}/guide-link`)).json()).link.opened_at, null);
      await fetch(`${origin}/api/guide/${link.code}`);
      assert.ok((await (await studio(`/inquiries/${id}/guide-link`)).json()).link.opened_at, 'the couple opening it is noted');

      // Their package is priced at their prices on the server, whatever the browser says.
      const send = (choice) => fetch(`${origin}/api/guide/${link.code}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(choice) });
      const sent = await send({ hours: 8, album: '10', session: true, total: 1 });
      assert.deepEqual(await sent.json(), { ok: true, total: 4000 + 400 + 700, collection: '' });
      assert.match((await store.getInquiry(id)).inquiry.fields.package, /Engagement session: included/);
      // Their own six-hour price wins over the public guide.
      assert.deepEqual(await (await send({ hours: 6 })).json(), { ok: true, total: 3750, collection: 'Essential' });
      assert.equal((await store.getInquiry(id)).inquiry.price, 3750);

      // After the held date their guide is back on the usual prices.
      const changed = await studio(`/inquiries/${id}/guide-link`, 'PUT', { ...body, couple: { names: 'Jo & Max' }, held_until: '2020-01-01' });
      assert.equal(changed.status, 200);
      const expired = await (await fetch(`${origin}/api/guide/${link.code}?preview=1`)).json();
      assert.equal(expired.prices, null);
      assert.equal(expired.expired, true);
      assert.equal(expired.heldUntil, 'January 1, 2020');
      assert.deepEqual(await (await send({ hours: 8, album: '10' })).json(), { ok: true, total: 5200, collection: 'Signature' });

      for (const [bad, message] of [
        [{ ...body, prices: { ...own, sevenHours: 50 } }, /at least \$100/],
        [{ ...body, prices: { ...own, sixHours: 4200 } }, /less than the seven-hour price/],
        [{ ...body, start: 'deluxe' }, /collections/],
        [{ ...body, held_until: 'soon' }, /real date/],
        [{ ...body, couple: { email: 'nope' } }, /email/],
        [{ ...body, couple: { names: '', email: '' } }, /names or an email/]
      ]) {
        const refused = await studio(`/inquiries/${id}/guide-link`, 'PUT', bad);
        assert.equal(refused.status, 400, JSON.stringify(bad));
        assert.match((await refused.json()).error, message);
      }
      const nobody = await studio('/guide-links', 'POST', { ...body, couple: {} });
      assert.equal(nobody.status, 400);
      assert.equal((await store.listInquiries()).length, 1);
    });
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a pre-snapshot personal link keeps the earlier rates until explicitly changed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-legacy-'));
  const file = path.join(dir, 'studio.sqlite');
  const store = createStore({ STUDIO_DB_PATH: file });
  try {
    await store.ready();
    const { id } = await store.createInquiry({ names: 'Legacy couple' });
    const old = 'z'.repeat(24);
    const db = new DatabaseSync(file);
    try {
      db.prepare('INSERT INTO guide_links (code, inquiry_id) VALUES (?, ?)').run(old, Number(id));
    } finally { db.close(); }
    assert.equal((await store.guideLink(id)).code, old);
    const details = await store.guideLinkDetails(id);
    const { prices } = await store.guideCouple(old);
    assert.deepEqual(details.prices, prices);
    assert.equal(pricePackage(P.collections.essential, prices).total, null);
    assert.equal(pricePackage(P.collections.signature, prices).total, 5700);
    assert.equal(pricePackage(P.collections.heirloom, prices).total, 7500);
    assert.equal(pricePackage(P.collections.signature).total, 5200);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a database a guide link is simply not found', async () => {
  await withSite({ store: null }, async (origin) => {
    const response = await fetch(`${origin}/api/guide/${'A'.repeat(24)}`);
    assert.equal(response.status, 404);
    const post = await fetch(`${origin}/api/guide/${'A'.repeat(24)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"hours":8}' });
    assert.equal(post.status, 404);
  });
});
