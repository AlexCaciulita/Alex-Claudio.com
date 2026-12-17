import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import guide from '../server/guide.js';

const home = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const { priceList, pricePackage, money } = guide;

test('published homepage rates and package links agree with the server quote calculator', () => {
  const rates = [...home.matchAll(/data-h="(\d+)">[^<]+<span class="rate">([^<]+)<\/span>/g)];
  assert.deepEqual(rates.map(([, h]) => Number(h)), [6, 7, 8, 10]);
  for (const [, h, price] of rates) {
    assert.equal(price, money(pricePackage({ hours: Number(h) }).total), h);
  }
  const { essential, signature, heirloom } = priceList().collections;
  assert.equal(essential.second, false);
  assert.ok(home.match(/<p class="lede"[^>]*>([^<]+)<\/p>/)[1].includes(money(pricePackage(essential).total)));
  for (const c of [signature, heirloom]) {
    const link = home.split('href="/guide/?c=' + c.name.toLowerCase() + '#build">')[1]?.split('</a>')[0];
    assert.ok(link?.includes(money(pricePackage(c).total)), c.name);
  }
  assert.ok(home.includes('add a second photographer for ' + money(priceList().secondPhotographer) + ' with eight hours or more'));
  assert.equal(priceList().secondFromHours, 8);
  assert.doesNotMatch(home, /price your proposal around it/);
});

test('visitors can find events and ask for a complete gallery from the inquiry form', () => {
  assert.match(home, /<nav class="nav-links"[^>]*>[\s\S]*?href="\/events\/"[^>]*>Events<\/a>/);
  assert.match(home, /href="#letter" id="askGallery"/);
  const form = home.match(/<form class="letter-form"[\s\S]*?<\/form>/)[0];
  assert.match(form, /type="checkbox" id="fGallery"/);
  assert.match(form, /<select id="fSource" name="source">\s*<option value="">Optional/);
  assert.match(home, /if \(\$\('#fGallery'\).checked\) data.set\('message', 'Please include a full wedding gallery/);
});

test('fast autofill waits out the spam window before recording the real page time', async () => {
  const { default: spam } = await import('../server/spam.js');
  const { runInNewContext } = await import('node:vm');
  for (const source of [home, readFileSync(new URL('../guide/guide.js', import.meta.url), 'utf8')]) {
    const timing = source.match(/const wait = \d+ - performance.now\(\);[\s\S]*?data.set\('t',[^\n]+/)[0];
    for (const start of [120, 2999.5, 4100]) {
      let now = start;
      const data = new URLSearchParams();
      const setTimeout = (resolve, ms) => { now += ms; resolve(); };
      await runInNewContext('(async () => {' + timing + '})()', { data, setTimeout, performance: { now: () => now } });
      assert.equal(Number(data.get('t')), Math.round(now));
      assert.equal(spam.spamReason('contact', Object.fromEntries(data)), null);
      if (start > spam.MIN_OPEN_MS) assert.equal(now, start);
    }
  }
});
