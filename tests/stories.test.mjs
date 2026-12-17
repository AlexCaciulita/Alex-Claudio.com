import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const local = path => new URL('..' + path, import.meta.url);
const read = path => readFileSync(local(path), 'utf8');
const seabeck = '/stories/seabeck-wedding/';
const farm = '/stories/lord-hill-farms-wedding/';

for (const path of ['/stories/', seabeck, farm]) {
  test(path + ' has canonical metadata, local assets and a route to inquiry', () => {
    const html = read(path + 'index.html');
    const canonical = 'https://alex-claudio.com' + path;
    assert.ok(html.includes('rel="canonical" href="' + canonical + '"'));
    assert.ok(html.includes('property="og:url" content="' + canonical + '"'));
    const article = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)[1]);
    assert.equal(article.url, canonical);
    assert.ok(existsSync(local(new URL(article.image).pathname)));
    assert.equal([...html.matchAll(/<h1>/g)].length, 1);
    assert.ok(html.includes('<h1>' + article.headline + '</h1>'));
    assert.ok(html.includes('href="/#letter"'));
    assert.ok(html.includes('href="/?gallery=1#letter"'));
    assert.ok(html.includes('href="/#collections"'));
    assert.ok(html.includes('/assets/visits.js'));
    assert.doesNotMatch(html, /\/gallery\/|\/for\/|\/couple\/|\/contract\//);
    for (const [, asset] of html.matchAll(/(\/assets\/[a-zA-Z0-9./-]+)/g)) {
      assert.ok(existsSync(local(asset)), asset);
    }
    for (const [img] of html.matchAll(/<img [^>]*>/g)) {
      assert.match(img, /alt="[^"]+"/);
      assert.match(img, /width="\d+" height="\d+"/);
      assert.match(img, /srcset="[^"]+"/);
    }
    for (const other of [seabeck, farm].filter(route => route !== path)) {
      assert.ok(html.includes('href="' + other + '"'));
    }
  });
}

test('the Seabeck essay uses only existing public photographs and the farm links the approved post', () => {
  const html = read(seabeck + 'index.html');
  const portfolio = read('/portfolio/index.html');
  const photos = [...html.matchAll(/<img src="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(photos).size, 7);
  for (const src of photos) assert.ok(portfolio.includes(src), src);
  const venue = read(farm + 'index.html');
  assert.ok(venue.includes('https://www.instagram.com/alexclaudiophotography/p/Des94YLG0IX/'));
  assert.ok(venue.includes('https://lordhillfarms.com/Weddings.html'));
  assert.ok(venue.includes('Rings from my studio portfolio'));
});

test('the portfolio offers a route into a wedding and a full gallery request', () => {
  for (const file of ['/design/work.html', '/portfolio/index.html']) {
    const html = read(file);
    for (const route of ['/events/', '/stories/', seabeck, '/?gallery=1#letter']) {
      assert.ok(html.includes('href="' + route + '"'), file + ' ' + route);
    }
  }
});
