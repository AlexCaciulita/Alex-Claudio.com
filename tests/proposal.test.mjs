import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
// Every couple's page is a folder under for/ with its own index.html.
const pages = readdirSync(new URL('for/', root), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => `for/${entry.name}/index.html`);

test('couple proposal pages stay private to their link', () => {
  assert.ok(pages.length > 0);
  const sitemap = read('sitemap.xml');
  for (const path of pages) {
    const html = read(path);
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/, path);
    assert.doesNotMatch(html, /rel="canonical"/, path);
    assert.ok(!sitemap.includes(path.replace(/index\.html$/, '')), path);
    // The only email address on a couple's page is the studio's own.
    for (const [address] of html.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) assert.equal(address, 'contact@alex-claudio.com', path);
  }
});

test('couple proposal pages use only images and fonts the site serves', () => {
  for (const path of pages) {
    const html = read(path);
    assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic|data:image/, path);
    for (const [src] of html.matchAll(/\/assets\/[\w./-]+\.(?:webp|woff2)/g)) {
      assert.ok(existsSync(new URL(src.slice(1), root)), src);
    }
    const block = html.match(/<script type="application\/json" id="proposal">([\s\S]*?)<\/script>/);
    assert.ok(block, path);
    const config = JSON.parse(block[1]);
    for (const key of ['essential', 'signature', 'heirloom']) assert.ok(config.collections[key], key);
  }
  for (const font of ['bodoni-moda-normal-latin', 'bodoni-moda-italic-latin', 'inter-normal-latin']) {
    assert.ok(existsSync(new URL(`assets/fonts/${font}.woff2`, root)), font);
  }
});

test('the server marks couple proposal pages noindex', async () => {
  const { createApp } = require('../server');
  const server = createApp({ store: null }).listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const path = '/' + pages[0].replace(/index\.html$/, '');
    const page = await fetch(origin + path);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    const home = await fetch(origin + '/');
    assert.equal(home.headers.get('x-robots-tag'), null);
    const moved = await fetch(origin + '/for/andrew-and-mylaina-mqkl8/?a=1', { redirect: 'manual' });
    assert.equal(moved.status, 301);
    assert.equal(moved.headers.get('location'), '/for/andrew-and-mylaina-investment/?a=1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
