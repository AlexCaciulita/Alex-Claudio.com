import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import spam from '../server/spam.js';
import submissions from '../server/submissions.js';

const root = new URL('../', import.meta.url);
const html = readFileSync(new URL('events/index.html', root), 'utf8');
const client = readFileSync(new URL('events/events.js', root), 'utf8');

test('Seattle events has its own canonical, heading, local imagery and offer markup', () => {
  assert.equal(html.match(/<h1\b/g).length, 1);
  assert.match(html, /rel="canonical" href="https:\/\/alex-claudio.com\/events\/"/);
  assert.match(html, /<script src="\/assets\/visits.js\?v=\d+" defer><\/script>/);
  for (const [, path] of html.matchAll(/(?:src|href)="\/(.*?)(?:\?[^"]*)?"/g)) {
    assert.ok(existsSync(new URL(path.split('#')[0], root)), path);
  }
  const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
  const service = graph.find(item => item['@type'] === 'Service');
  assert.deepEqual(service.offers.map(o => o.price), [600, 1200]);
  assert.deepEqual(graph.find(item => item['@type'] === 'BreadcrumbList').itemListElement.map(o => o.item),
    ['https://alex-claudio.com/', 'https://alex-claudio.com/events/']);
  const [events, weddings] = html.split('<section id="micro-weddings"');
  assert.match(events, /Two hours<\/dt><dd>\$600/);
  assert.match(events, /Four hours<\/dt><dd>\$1,200/);
  assert.match(events, /additional hour<\/dt><dd>\$300/);
  assert.match(weddings, /Two hours<\/dt><dd>\$1,200/);
  assert.match(weddings, /Four hours<\/dt><dd>\$2,200/);
  assert.match(weddings, /\$3,500 for six hours/);
});

// Drive the real client submission handlers without a network, a mailbox or production data.
function page({ turnstile = false, success = true, hash = '', search = '' } = {}) {
  const calls = [], resets = [];
  let time = 1200;
  const node = (value = '') => ({
    value, classList: { toggle() {} }, focus() {},
    addEventListener(name, handle) { this[name] = handle; }
  });
  const fields = {
    'form-name': 'contact', source: 'Events page', website: '', company: '', collection: '', hours: '2 hours',
    names: 'Sam Example', email: 'sam@example.org', event_date: 'September 2027', location: '', message: ' A toast at dinner. '
  };
  const send = node();
  const form = {
    ...node(), action: '/api/submissions', hidden: true, reset() {}, querySelector: () => send,
    elements: Object.fromEntries(Object.entries(fields).map(([name, v]) => [name, node(v)]))
  };
  const estimate = node(), response = node();
  const links = [...html.matchAll(/data-service="([^"]+)"/g)].map(([, service]) => ({ ...node(), dataset: { service } }));
  const document = {
    getElementById: id => ({ 'event-form': form, response, estimate, brief: node(), check: node() })[id],
    querySelectorAll: () => links,
    createElement: () => node(),
    head: { appendChild: script => script.load() }
  };
  const window = { location: { hash, search }, turnstile: {
    render(container, options) { assert.equal(options.action, 'contact'); return 0; },
    getResponse: () => 'test-proof', reset: id => resets.push(id)
  } };
  const fetch = async (url, init) => {
    if (url === '/api/form-config') return Response.json({ turnstileSiteKey: turnstile ? 'key' : null });
    calls.push({ url, init });
    return success ? Response.json({ ok: true }) : Response.json({ error: 'Unavailable' }, { status: 503 });
  };
  class FormData {
    constructor(f) { return Object.entries(f.elements).map(([name, el]) => [name, el.value]); }
  }
  runInNewContext(client, { document, window, fetch, FormData, URLSearchParams, AbortSignal,
    performance: { now: () => time }, setTimeout(fn, ms) { time += ms; fn(); } });
  return { form, send, calls, links, resets, response, estimate, submit: () => form.submit({ preventDefault() {} }) };
}

test('each service preserves its identity through the existing inquiry protocol', async () => {
  assert.match(html, /<form [^>]*method="post" action="\/api\/submissions"/);
  for (const field of ['company', 'website', 'source', 'collection', 'hours', 'event_date', 'names', 'location', 'email', 'message']) {
    assert.ok(html.includes('name="' + field + '"'), field);
  }
  for (const service of ['Private celebration', 'Corporate event', 'Micro wedding']) {
    const p = page();
    p.links.find(link => link.dataset.service === service).click();
    assert.match(p.estimate.textContent, service === 'Micro wedding' ? /\$1,200/ : /\$600/);
    p.form.elements.hours.value = '4 hours';
    p.form.elements.hours.change();
    assert.match(p.estimate.textContent, service === 'Micro wedding' ? /\$2,200/ : /\$1,200/);
    await Promise.all([p.submit(), p.submit()]);
    assert.equal(p.calls.length, 1);
    const { url, init } = p.calls[0];
    assert.equal(url, '/api/submissions');
    assert.equal(init.method, 'POST');
    const data = Object.fromEntries(new URLSearchParams(init.body));
    assert.equal(data.message, service + '\nA toast at dinner.');
    assert.equal(data.collection, service);
    assert.equal(data.source, 'Events page');
    assert.equal(data.hours, '4 hours');
    assert.equal(data['form-name'], 'contact');
    assert.equal(spam.spamReason('contact', data), null);
    assert.equal(spam.missingPageTime('contact', data), false);
    submissions.validateSubmission('contact', data);
    assert.ok(p.form.hidden);
    assert.match(p.response.textContent, /received your inquiry/);
  }
});

test('challenge proof is sent once and a failed request keeps the original details for retry', async () => {
  const p = page({ turnstile: true, success: false });
  p.links[0].click();
  await p.submit();
  assert.equal(new URLSearchParams(p.calls[0].init.body).get('cf-turnstile-response'), 'test-proof');
  assert.deepEqual(p.resets, [0]);
  assert.equal(p.form.hidden, false);
  assert.equal(p.send.disabled, false);
  assert.match(p.response.textContent, /Unavailable.*contact@alex-claudio.com/);
  assert.equal(p.form.elements.names.value, 'Sam Example');
});

test('a courthouse deep link keeps wedding pricing separate and carries the referral', async () => {
  const p = page({ hash: '#micro-weddings', search: '?utm_source=ig' });
  assert.equal(p.form.elements.collection.value, 'Micro wedding');
  assert.match(p.estimate.textContent, /\$1,200 on select dates/);
  await p.submit();
  assert.equal(new URLSearchParams(p.calls[0].init.body).get('source'), 'Instagram');
});

test('corporate briefs prompt for use and timing without overwriting visitor input', () => {
  const p = page({ search: '?utm_source=unknown' });
  p.links.find(l => l.dataset.service === 'Corporate event').click();
  assert.match(p.form.elements.message.placeholder, /deadline and intended use/);
  assert.equal(p.form.elements.source.value, 'Events page');
  p.links.find(l => l.dataset.service === 'Private celebration').click();
  assert.doesNotMatch(p.form.elements.message.placeholder, /deadline/);
  assert.equal(p.form.elements.message.value.trim(), 'A toast at dinner.');
});
