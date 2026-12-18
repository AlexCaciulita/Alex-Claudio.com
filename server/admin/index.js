// The studio dashboard at /admin: a password sign-in and a small JSON API for the dashboard page.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { STATUSES, TEXT_LIMITS, safeMessage } = require('./store');
const { RANGES } = require('./analytics');
const { cleanFields, cleanTask, cleanTimelineItem, cleanPayment, TIME } = require('./fields');
const { GALLERY_SLUG } = require('./project');
const { getGallery: loadGallery } = require('../gallery');
const { calendarFeed } = require('./ical');
const { isValidIsoDate, parseWeddingDate } = require('./dates');
const { KINDS: REMINDER_KINDS, compose: composeReminder, createMailer } = require('./reminders');
const { mountSales, createIntake } = require('./sales-intake');
const { hash } = require('./sales');
const { priceList, readPrices, usualPrices } = require('../guide');

const ASSETS = path.join(__dirname, 'assets');
const SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_IP_LIMIT = 5;
const LOGIN_GLOBAL_LIMIT = 50;
const DEVICE_MAX_MS = 180 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 12;
const FAILED_LOGIN_DELAY_MS = 400;
const ID = /^\d{1,18}$/;
// Gallery photos (a couple's cover) come from the photo storage's public address, so it may show images too.
const cspFor = (photoOrigin) => `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:${photoOrigin ? ` ${photoOrigin}` : ''}; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
const GALLERY_CACHE_MS = 5 * 60 * 1000;
const SETTINGS = [
  ['ADMIN_PASSWORD', 'Studio sign-in password'],
  ['RAILWAY_VOLUME_MOUNT_PATH', 'Railway volume (where the dashboard keeps its file)'],
  ['STUDIO_DB_PATH', 'Another location for the dashboard\u2019s file (optional)'],
  ['DATABASE_PATH', 'The earlier dashboard\u2019s file (read only)'],
  ['RESEND_API_KEY', 'Inquiry and reminder emails (Resend)'],
  ['STUDIO_FROM_EMAIL', 'Sender for emails to couples (an address on your domain)'],
  ['CONTACT_TO_EMAIL', 'Inquiry email recipient'],
  ['GOOGLE_SHEET_ID', 'Google Sheet for inquiries'],
  ['R2_BUCKET_NAME', 'Client gallery storage'],
  ['STRIPE_SECRET_KEY', 'Card payments (Stripe)'],
  ['STRIPE_WEBHOOK_SECRET', 'Stripe payment confirmations (webhook)'],
  ['OPENROUTER_API_KEY', 'Studio assistant (OpenRouter)'],
  ['ANTHROPIC_API_KEY', 'Studio assistant (Claude, used when there is no OpenRouter key)']
];
const SHOW_VALUE = new Set(['CONTACT_TO_EMAIL', 'STUDIO_FROM_EMAIL', 'RAILWAY_VOLUME_MOUNT_PATH', 'STUDIO_DB_PATH', 'DATABASE_PATH']);

const sha256 = (value) => crypto.createHash('sha256').update(String(value), 'utf8').digest();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const PLAIN_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// What the studio's pricing-link form sends: the couple, their prices, a note for their guide, the collection it
// opens on, and the last day the prices are held (or none).
function readGuideLinkBody(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const given = b.couple && typeof b.couple === 'object' && !Array.isArray(b.couple) ? b.couple : {};
  const couple = {};
  for (const key of ['names', 'email', 'wedding_date', 'location']) if (has(given, key)) couple[key] = given[key];
  const { fields, error: coupleError } = cleanFields(couple);
  if (coupleError) return { error: coupleError };
  if (fields.email && !PLAIN_EMAIL.test(fields.email)) return { error: 'That email doesn\u2019t look right.' };
  const { prices, error } = readPrices(b.prices);
  if (error) return { error };
  if (b.note !== undefined && typeof b.note !== 'string') return { error: 'The note must be text.' };
  const note = (b.note || '').trim().slice(0, 800);
  const start = b.start === undefined || b.start === null ? '' : String(b.start);
  if (start && !has(priceList().collections, start)) return { error: 'Choose one of the collections, or none.' };
  const heldUntil = b.held_until === undefined || b.held_until === null || b.held_until === '' ? null : b.held_until;
  if (heldUntil !== null && !isValidIsoDate(heldUntil)) return { error: 'Use a real date for how long the prices are held, or clear it.' };
  return { couple: fields, link: { prices, note, start, held_until: heldUntil } };
}

function readCookies(header) {
  const cookies = Object.create(null);
  for (const part of String(header || '').split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    if (name && !(name in cookies)) cookies[name] = part.slice(at + 1).trim();
  }
  return cookies;
}

function passwordState(env) {
  const value = String(env.ADMIN_PASSWORD || '');
  if (!value) return { state: 'missing' };
  if (value.length < MIN_PASSWORD_LENGTH) return { state: 'short' };
  return { state: 'ok', digest: sha256(value) };
}

// Browsers that have signed in before carry a signed note saying so. It grants nothing by itself;
// it only lets the owner past the site-wide failure limit, which strangers could otherwise trip
// on purpose to lock everyone out. It is signed with a random key that never leaves the server,
// so a copied note reveals nothing about the password, and it covers a hash of the password, so
// changing ADMIN_PASSWORD voids every note.
const deviceMac = (secret, passwordDigest, issued) => crypto.createHmac('sha256', secret)
  .update(`device:${issued}:`).update(passwordDigest).digest('base64url');
const deviceNote = (secret, passwordDigest, now = Date.now()) => {
  const issued = now.toString(36);
  return `${issued}.${deviceMac(secret, passwordDigest, issued)}`;
};
function knownDevice(note, secret, passwordDigest, now = Date.now()) {
  const match = /^([0-9a-z]{1,12})\.([\w-]{43})$/.exec(String(note || ''));
  if (!match) return false;
  const issued = parseInt(match[1], 36);
  if (!(issued <= now + 5 * 60 * 1000 && now - issued < DEVICE_MAX_MS)) return false;
  const wanted = Buffer.from(deviceMac(secret, passwordDigest, match[1]));
  const sent = Buffer.from(match[2]);
  return sent.length === wanted.length && crypto.timingSafeEqual(sent, wanted);
}

function createLoginLimiter() {
  const byIp = new Map();
  let everyone = [];
  const recent = (times, now) => times.filter((time) => now - time < LOGIN_WINDOW_MS);
  return {
    blocked(ip, trusted = false, now = Date.now()) {
      everyone = recent(everyone, now);
      const mine = recent(byIp.get(ip) || [], now);
      if (mine.length) byIp.set(ip, mine); else byIp.delete(ip);
      return mine.length >= LOGIN_IP_LIMIT || (!trusted && everyone.length >= LOGIN_GLOBAL_LIMIT);
    },
    fail(ip, now = Date.now()) {
      const mine = recent(byIp.get(ip) || [], now);
      mine.push(now);
      byIp.set(ip, mine);
      everyone.push(now);
      if (byIp.size > 5000) for (const [key, times] of byIp) if (!recent(times, now).length) byIp.delete(key);
    },
    succeed(ip) { byIp.delete(ip); }
  };
}

function createSessions() {
  const sessions = new Map();
  const expired = (session, now) => now - session.seen > SESSION_IDLE_MS || now - session.created > SESSION_MAX_MS;
  return {
    create() {
      const now = Date.now();
      for (const [key, session] of sessions) if (expired(session, now)) sessions.delete(key);
      const token = crypto.randomBytes(32).toString('base64url');
      const csrf = crypto.randomBytes(24).toString('base64url');
      sessions.set(sha256(token).toString('hex'), { csrf, created: now, seen: now });
      return token;
    },
    get(token) {
      if (!token || token.length > 128) return null;
      const key = sha256(token).toString('hex');
      const session = sessions.get(key);
      if (!session) return null;
      const now = Date.now();
      if (expired(session, now)) {
        sessions.delete(key);
        return null;
      }
      session.seen = now;
      return { key, csrf: session.csrf };
    },
    destroy(key) { sessions.delete(key); }
  };
}

function volumeFiles(root) {
  if (!root) return null;
  const files = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { return; }
    for (const entry of entries) {
      if (files.length >= 60) return;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        files.push({ path: `${rel}/`, size: null });
        if (depth < 2) walk(full, depth + 1);
      } else {
        let size = null;
        try { size = fs.statSync(full).size; } catch (error) { size = null; }
        files.push({ path: rel, size });
      }
    }
  };
  walk(root, 0);
  return files;
}

const page = (title, bodyClass, body, head = '') => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="stylesheet" href="/assets/fonts/the-day.css">
<link rel="stylesheet" href="/admin/assets/admin.css">
<link rel="stylesheet" href="/admin/assets/studio.css">
${head}
</head>
<body class="${bodyClass}">
${body}
</body>
</html>`;

function loginPage(message, disabled) {
  return page('Sign in · Studio · Alex Claudio', 'login-page', `<main class="login-card">
  <img class="login-mark" src="/favicon.svg" alt="" width="64" height="64">
  <p class="eyebrow">Alex Claudio &middot; Studio</p>
  <h1>Sign in</h1>
  ${message ? `<p class="login-message" role="alert">${escapeHtml(message)}</p>` : ''}
  <form method="post" action="/admin/login">
    <input type="text" name="username" value="Alex Claudio Studio" autocomplete="username" hidden>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required${disabled ? ' disabled' : ' autofocus'}>
    <button type="submit"${disabled ? ' disabled' : ''}>Sign in</button>
  </form>
  <a class="login-back" href="/">Back to the website</a>
</main>`);
}

function createAdminRouter({ store = null, env = process.env, assistant = null, getGallery = loadGallery, mailer = null, intake = createIntake(store,env) } = {}) {
  const mail = mailer || createMailer({ env });
  const publicOrigin = (req) => (env.PUBLIC_ORIGIN || `https://${req.hostname}`).replace(/\/$/, '');
  const photoOrigin = (() => {
    const value = String(env.R2_PUBLIC_DOMAIN || '').trim().replace(/\/$/, '');
    if (!value) return '';
    try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).origin; } catch (error) { return ''; }
  })();
  const CSP = cspFor(photoOrigin);
  // What a linked gallery holds, for the couple's page. Looked up at most every five minutes per gallery.
  const galleryCache = new Map();
  const gallerySummary = async (slug) => {
    const cached = galleryCache.get(slug);
    if (cached && Date.now() - cached.at < GALLERY_CACHE_MS) return cached.value;
    let value;
    try {
      const gallery = await getGallery(slug);
      const counts = {};
      for (const category of ['engagement', 'session', 'wedding']) if (gallery[category] && gallery[category].length) counts[category] = gallery[category].length;
      const firstPhoto = ['wedding', 'engagement', 'session'].map((c) => (gallery[c] || [])[0]).find(Boolean);
      value = {
        slug, url: `/gallery/${slug}`, found: true, name: gallery.name, date: gallery.date, counts,
        hero: gallery.hero || (firstPhoto ? firstPhoto.url : null), hero_position: gallery.heroPosition || null
      };
    } catch (error) {
      value = { slug, url: `/gallery/${slug}`, found: false, reason: error && error.status === 404 ? 'No photos under that name yet.' : 'The photo storage couldn\u2019t be reached.' };
      if (!(error && error.status === 404)) { galleryCache.delete(slug); return value; }
    }
    galleryCache.set(slug, { at: Date.now(), value });
    return value;
  };
  const router = express.Router();
  const limiter = createLoginLimiter();
  const sessions = createSessions();

  // The key for device notes lives in the database, so notes survive deploys. Sign-in never waits
  // for it: until it has loaded (or with no database) a key made at startup is used instead, and
  // notes signed with that one simply stop counting later.
  const startupSecret = crypto.randomBytes(32);
  let storedSecret = null;
  let loadingSecret = null;
  const deviceSecret = () => {
    if (!storedSecret && !loadingSecret && store && typeof store.deviceSecret === 'function') {
      loadingSecret = Promise.resolve()
        .then(() => store.deviceSecret())
        .then((value) => { if (Buffer.isBuffer(value) && value.length >= 32) storedSecret = value; })
        .catch(() => { /* the database is unavailable; try again on the next sign-in */ })
        .finally(() => { loadingSecret = null; });
    }
    return storedSecret || startupSecret;
  };
  deviceSecret();

  const cookieName = (req) => (req.secure ? '__Secure-ac_studio' : 'ac_studio');
  const deviceCookieName = (req) => (req.secure ? '__Secure-ac_device' : 'ac_device');
  const sessionCookie = (req, value, maxAge) => [
    `${cookieName(req)}=${value}`, 'Path=/admin', 'HttpOnly', 'SameSite=Lax',
    ...(maxAge !== undefined ? [`Max-Age=${maxAge}`] : []), ...(req.secure ? ['Secure'] : [])
  ].join('; ');
  const deviceCookie = (req, value) => [
    `${deviceCookieName(req)}=${value}`, 'Path=/admin/login', 'HttpOnly', 'SameSite=Strict',
    `Max-Age=${Math.floor(DEVICE_MAX_MS / 1000)}`, ...(req.secure ? ['Secure'] : [])
  ].join('; ');
  // Changes must come from this site's own pages. Browsers state where a request came from in
  // Sec-Fetch-Site, which page scripts can't forge; without it, the Origin host is compared (not the
  // scheme, because the hosting proxy terminates HTTPS). Clients that send neither aren't browsers,
  // so cross-site request forgery doesn't apply to them; they still need the password or the token.
  const sameOrigin = (req) => {
    const site = String(req.get('sec-fetch-site') || '').trim().toLowerCase();
    if (site) return site === 'same-origin';
    const origin = req.get('origin');
    if (!origin) return true;
    let host;
    try { host = new URL(origin).host.toLowerCase(); } catch (error) { return false; }
    if (!host) return false;
    return [req.get('host'), req.get('x-forwarded-host')]
      .filter(Boolean)
      .some((value) => String(value).split(',')[0].trim().toLowerCase() === host);
  };
  const csrfOk = (req) => {
    const sent = Buffer.from(String(req.get('x-csrf-token') || ''));
    const wanted = Buffer.from(req.studio.csrf);
    return sent.length === wanted.length && crypto.timingSafeEqual(sent, wanted) && sameOrigin(req);
  };

  // Every dashboard response: never cached, never indexed, never framed, scripts only from this site.
  router.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': CSP,
      'Cross-Origin-Opener-Policy': 'same-origin'
    });
    next();
  });

  // The password never travels over plain HTTP: requests the proxy marks as http are refused.
  router.use((req, res, next) => {
    const proto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
    if (proto !== 'http') return next();
    if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(301, `https://${req.hostname}${req.originalUrl}`);
    return res.status(403).type('text').send('HTTPS required');
  });

  router.get('/assets/admin.css', (req, res) => res.type('text/css').sendFile(path.join(ASSETS, 'admin.css'), { cacheControl: false }));
  router.get('/assets/studio.css', (req,res)=>res.type('text/css').sendFile(path.join(ASSETS,'studio.css'),{cacheControl:false}));
  router.get('/assets/sales.js', (req,res)=>res.type('application/javascript').sendFile(path.join(ASSETS,'sales.js'),{cacheControl:false}));
  router.get('/assets/admin.js', (req, res) => res.type('application/javascript').sendFile(path.join(ASSETS, 'admin.js'), { cacheControl: false }));

  const currentSession = (req) => sessions.get(readCookies(req.headers.cookie)[cookieName(req)]);

  // The calendar feed for phones. Calendar apps can't sign in, so the private key in the address is the
  // only thing that opens it; making a new address in the dashboard stops the old one.
  router.get('/feed/:key/weddings.ics', async (req, res) => {
    if (!store) return res.status(404).type('text').send('Not found');
    let key;
    try { key = await store.feedKey(); } catch (error) { return res.status(503).type('text').send('Unavailable'); }
    const sent = Buffer.from(String(req.params.key || ''));
    const wanted = Buffer.from(key);
    if (sent.length !== wanted.length || !crypto.timingSafeEqual(sent, wanted)) {
      await sleep(FAILED_LOGIN_DELAY_MS);
      return res.status(404).type('text').send('Not found');
    }
    const origin = `https://${req.hostname}`;
    res.type('text/calendar; charset=utf-8').send(calendarFeed(await store.feedEntries(), origin));
  });

  router.get('/login', (req, res) => {
    if (currentSession(req)) return res.redirect(303, '/admin');
    const password = passwordState(env);
    if (password.state === 'missing') return res.status(503).send(loginPage('Sign-in isn\u2019t set up yet. Add an ADMIN_PASSWORD variable (at least 12 characters) to the website service on Railway.', true));
    if (password.state === 'short') return res.status(503).send(loginPage('The ADMIN_PASSWORD variable on Railway is too short. Use at least 12 characters.', true));
    res.send(loginPage('', false));
  });

  router.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).send(loginPage('Please sign in from this page.', false));
    const password = passwordState(env);
    if (password.state !== 'ok') return res.status(503).send(loginPage('Sign-in isn\u2019t set up yet.', true));
    const ip = req.ip || 'unknown';
    const trusted = knownDevice(readCookies(req.headers.cookie)[deviceCookieName(req)], deviceSecret(), password.digest);
    if (limiter.blocked(ip, trusted)) return res.status(429).send(loginPage('Too many attempts. Please wait 15 minutes and try again.', false));
    const body = req.body || {};
    const given = typeof body.password === 'string' ? body.password : '';
    const ok = given.length > 0 && given.length <= 1024 && crypto.timingSafeEqual(sha256(given), password.digest);
    if (!ok) {
      limiter.fail(ip);
      console.warn(`Studio sign-in failed from ${ip}`);
      await sleep(FAILED_LOGIN_DELAY_MS);
      return res.status(401).send(loginPage('That password isn\u2019t right.', false));
    }
    limiter.succeed(ip);
    res.append('Set-Cookie', sessionCookie(req, sessions.create()));
    res.append('Set-Cookie', deviceCookie(req, deviceNote(deviceSecret(), password.digest)));
    console.log(`Studio sign-in from ${ip}`);
    res.redirect(303, '/admin');
  });

  // Everything below needs a signed-in session.
  router.use((req, res, next) => {
    const session = currentSession(req);
    if (!session) {
      if (req.path.startsWith('/api/') || req.method !== 'GET') return res.status(401).json({ error: 'Signed out. Please sign in again.' });
      return res.redirect(303, '/admin/login');
    }
    req.studio = session;
    next();
  });

  router.post('/logout', (req, res) => {
    if (!csrfOk(req)) return res.status(403).json({ error: 'Please reload the page and try again.' });
    sessions.destroy(req.studio.key);
    res.append('Set-Cookie', sessionCookie(req, '', 0));
    res.status(204).end();
  });

  router.get('/', (req, res) => {
    res.send(page('Studio · Alex Claudio', 'studio', '<div id="app"></div>\n<noscript><p class="noscript">The studio dashboard needs JavaScript.</p></noscript>',
      `<meta name="csrf" content="${escapeHtml(req.studio.csrf)}">\n<script src="/contract/contract-doc.js?v=1" defer></script>\n<script src="/contract/signature-pad.js?v=1" defer></script>\n<script src="/portal/questions.js?v=1" defer></script>\n<script src="/admin/assets/sales.js" defer></script>\n<script src="/admin/assets/admin.js" defer></script>`));
  });

  const api = express.Router();
  // Small JSON bodies everywhere, except a drawn signature, which is an image.
  const smallJson = express.json({ limit: '64kb' });
  api.use((req, res, next) => (req.path === '/signature' ? next() : smallJson(req, res, next)));
  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !csrfOk(req)) return res.status(403).json({ error: 'Please reload the page and try again.' });
    next();
  });

  api.get('/overview', async (req, res) => {
    const db = store ? await store.ping() : { configured: false, connected: false };
    let stats = null;
    if (db.connected) {
      try { stats = await store.stats(); } catch (error) { db.error = safeMessage(error); }
    }
    res.json({
      db,
      stats,
      settings: SETTINGS.map(([name, label]) => ({ name, label, present: Boolean(env[name]), value: SHOW_VALUE.has(name) && env[name] ? String(env[name]) : undefined })),
      volume: env.RAILWAY_VOLUME_MOUNT_PATH ? { path: env.RAILWAY_VOLUME_MOUNT_PATH, files: volumeFiles(env.RAILWAY_VOLUME_MOUNT_PATH) } : null,
      node: process.version
    });
  });

  api.use((req, res, next) => {
    if (!store) return res.status(503).json({ error: 'The dashboard has nowhere to save yet. See Setup.', code: 'no-database' });
    next();
  });

  const idParam = (req, res, name = 'id') => {
    const id = String(req.params[name] || '');
    if (!ID.test(id)) { res.status(404).json({ error: 'Not found.' }); return null; }
    return id;
  };

  mountSales(api, { store, mail, intake });

  api.get('/inquiries', async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 200);
    const status = STATUSES.includes(req.query.status) ? req.query.status : '';
    res.json({ inquiries: await store.listInquiries({ q, status }) });
  });

  api.post('/inquiries', async (req, res) => {
    const { fields, error } = cleanFields(req.body);
    if (error) return res.status(400).json({ error });
    if (!fields.names && !fields.email) return res.status(400).json({ error: 'Add at least the couple\u2019s names or an email.' });
    if (!fields.wedding_date && fields.event_date) fields.wedding_date = parseWeddingDate(fields.event_date);
    res.status(201).json({ inquiry: await store.createInquiry(fields) });
  });

  api.get('/inquiries/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const found = await store.getInquiry(id);
    if (!found) return res.status(404).json({ error: 'Not found.' });
    res.json({ ...found, drafts: typeof store.drafts === 'function' ? await store.drafts(id) : [] });
  });

  api.patch('/inquiries/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { fields, error } = cleanFields(req.body);
    if (error) return res.status(400).json({ error });
    const inquiry = await store.updateInquiry(id, fields, 'you');
    if (!inquiry) return res.status(404).json({ error: 'Not found.' });
    res.json({ inquiry });
  });

  api.delete('/inquiries/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    if (!(await store.deleteInquiry(id))) return res.status(404).json({ error: 'Not found.' });
    res.status(204).end();
  });

  api.post('/inquiries/:id/notes', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const body = typeof (req.body || {}).body === 'string' ? req.body.body.trim().slice(0, 5000) : '';
    if (!body) return res.status(400).json({ error: 'Write something first.' });
    const note = await store.addNote(id, body);
    if (!note) return res.status(404).json({ error: 'Not found.' });
    res.status(201).json({ note });
  });

  // The couple's own link to the pricing guide. A package they send from it comes back to this inquiry.
  api.post('/inquiries/:id/guide-link', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const link = await store.guideLink(id);
    if (!link) return res.status(404).json({ error: 'Not found.' });
    res.json({ code: link.code, path: `/guide/?for=${link.code}`, sent_at: link.sent_at });
  });

  // The couple's pricing link with everything set for it, and the usual prices to start the form from.
  api.get('/inquiries/:id/guide-link', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    res.json({ link: await store.guideLinkDetails(id), usual: usualPrices() });
  });

  // Sets up (or changes) the couple's pricing link. Their names, email, date and place are saved on the inquiry.
  api.put('/inquiries/:id/guide-link', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { couple, link, error } = readGuideLinkBody(req.body);
    if (error) return res.status(400).json({ error });
    if (has(couple, 'names') && has(couple, 'email') && !couple.names && !couple.email) return res.status(400).json({ error: 'Add at least the couple\u2019s names or an email.' });
    if (Object.keys(couple).length && !(await store.updateInquiry(id, couple, 'you'))) return res.status(404).json({ error: 'Not found.' });
    const saved = await store.saveGuideLink(id, link);
    if (!saved) return res.status(404).json({ error: 'Not found.' });
    res.json({ link: saved });
  });

  // The usual prices, for a new couple's pricing-link form.
  api.get('/guide-prices', (req, res) => res.json({ usual: usualPrices() }));

  // A pricing link for a couple who isn't in the dashboard yet: they're added, then their link is made.
  api.post('/guide-links', async (req, res) => {
    const { couple, link, error } = readGuideLinkBody(req.body);
    if (error) return res.status(400).json({ error });
    if (!couple.names && !couple.email) return res.status(400).json({ error: 'Add at least the couple\u2019s names or an email.' });
    const inquiry = await store.createInquiry({ ...couple, source: 'Pricing link' });
    const saved = await store.saveGuideLink(inquiry.id, link);
    res.status(201).json({ inquiry_id: inquiry.id, link: saved });
  });

  api.delete('/notes/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    if (!(await store.deleteNote(id))) return res.status(404).json({ error: 'Not found.' });
    res.status(204).end();
  });

  api.get('/today', async (req, res) => {
    const today = await store.today();
    if(store.salesQueue) {
      const rows=await store.salesQueue();
      today.sales = {reply:0,follow:0,waiting:0,check:0,booked:0,total:0};
      for(const item of rows) {
        if(Object.hasOwn(today.sales,item.stage))today.sales[item.stage]++;
        if(item.status==='booked') today.sales.booked++;
        if(!['paused','closed'].includes(item.stage)) today.sales.total++;
      }
      today.needs=today.needs.filter(n=>!['followup','reply'].includes(n.kind));
      for (const item of rows.filter(i=>['reply','follow','check'].includes(i.stage)).reverse()) {
        today.needs.unshift({kind:'sales',inquiry_id:item.id,names:item.names||item.email,
          text:item.stage==='check'?'Confirm delivery before retrying.':item.kind+' · '+item.source});
      }
    }
    const drafts = typeof store.draftCounts === 'function' ? await store.draftCounts() : {};
    for (const need of today.needs) if (need.kind === 'reply' && drafts[need.inquiry_id]) need.draft = true;
    if (typeof store.contractsWaiting === 'function') {
      for (const waiting of await store.contractsWaiting()) {
        const days = Math.floor((Date.now() - Date.parse(waiting.sent_at)) / 86400000);
        today.needs.push({
          kind: 'contract', inquiry_id: waiting.inquiry_id, names: waiting.names,
          text: `Contract sent ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}, not signed yet${waiting.viewed ? ' (they opened it)' : ' (not opened)'}.`
        });
      }
    }
    res.json(today);
  });

  // Puts back one change from the activity list (the assistant's, or your own).
  api.post('/activity/:id/undo', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const result = await store.undoActivity(id);
    if (result.error) return res.status(result.status || 409).json({ error: result.error });
    res.json({ ok: true });
  });

  api.delete('/drafts/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    if (!(await store.discardDraft(id))) return res.status(404).json({ error: 'Not found.' });
    res.status(204).end();
  });

  // The studio assistant. Without an OpenRouter or Anthropic key it says how to turn it on.
  const assistantReady = (res) => {
    if (assistant && assistant.enabled) return true;
    res.status(503).json({ error: 'The assistant isn\u2019t set up yet. Add an OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) variable to the website service on Railway.', code: 'no-assistant' });
    return false;
  };
  api.get('/assistant', async (req, res) => {
    if (!assistant || !assistant.enabled) return res.json({ enabled: false, turns: [] });
    res.json({ enabled: true, ...(await assistant.transcript()) });
  });
  api.post('/assistant', async (req, res) => {
    if (!assistantReady(res)) return;
    const message = typeof (req.body || {}).message === 'string' ? req.body.message.trim() : '';
    if (!message) return res.status(400).json({ error: 'Write something first.' });
    if (message.length > 4000) return res.status(400).json({ error: 'That\u2019s too long. Keep it under 4,000 characters.' });
    try {
      res.json(await assistant.chat(message));
    } catch (error) {
      console.error('Studio assistant failed:', safeMessage(error));
      const status = error && error.status;
      res.status(502).json({ error: status === 401 ? 'The assistant\u2019s API key on Railway was refused. Check it.'
        : status === 429 ? 'The model is busy or the account hit its limit. Try again in a minute.'
          : 'The assistant couldn\u2019t answer just now. Try again.' });
    }
  });
  api.post('/assistant/new', async (req, res) => {
    if (!assistantReady(res)) return;
    await assistant.newConversation();
    res.json({ ok: true });
  });

  api.get('/board', async (req, res) => {
    res.json({ cards: await store.board() });
  });

  api.post('/tasks', async (req, res) => {
    const { task, error } = cleanTask(req.body, true);
    if (error) return res.status(400).json({ error });
    const created = await store.addTask(task);
    if (!created) return res.status(404).json({ error: 'Not found.' });
    res.status(201).json({ task: created });
  });

  api.patch('/tasks/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { task, error } = cleanTask(req.body, false);
    if (error) return res.status(400).json({ error });
    const updated = await store.updateTask(id, task);
    if (!updated) return res.status(404).json({ error: 'Not found.' });
    res.json({ task: updated });
  });

  api.delete('/tasks/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    if (!(await store.deleteTask(id))) return res.status(404).json({ error: 'Not found.' });
    res.status(204).end();
  });

  const feedAddress = (req, key) => `https://${req.hostname}/admin/feed/${key}/weddings.ics`;
  api.get('/calendar-feed', async (req, res) => {
    res.json({ url: feedAddress(req, await store.feedKey()) });
  });
  api.post('/calendar-feed', async (req, res) => {
    res.json({ url: feedAddress(req, await store.feedKey(true)) });
  });

  // One couple's page: the day's timeline, the payment schedule, the gallery and the light on the day.
  const withGallery = async (project) => ({ ...project, gallery: project.gallery_slug ? await gallerySummary(project.gallery_slug) : null });

  api.get('/inquiries/:id/project', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const project = await store.project(id);
    if (!project) return res.status(404).json({ error: 'Not found.' });
    res.json(await withGallery(project));
  });

  api.put('/inquiries/:id/gallery', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    let slug = (req.body || {}).slug;
    slug = typeof slug === 'string' ? slug.trim().toLowerCase().replace(/^.*\/gallery\//, '').replace(/[/?#].*$/, '') : null;
    if (slug && !GALLERY_SLUG.test(slug)) return res.status(400).json({ error: 'Use the gallery\u2019s name from its link, like renee-alan.' });
    galleryCache.delete(slug);
    const project = await store.setGallery(id, slug || null);
    if (!project) return res.status(404).json({ error: 'Not found.' });
    res.json(await withGallery(project));
  });

  api.post('/inquiries/:id/timeline', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { item, error } = cleanTimelineItem(req.body, true);
    if (error) return res.status(400).json({ error });
    const created = await store.addTimelineItem(id, item);
    if (!created) return res.status(404).json({ error: 'Not found.' });
    res.status(201).json({ item: created });
  });

  api.post('/inquiries/:id/timeline/start', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const ceremony = String((req.body || {}).ceremony || '');
    if (!TIME.test(ceremony)) return res.status(400).json({ error: 'Give the ceremony time, like 16:00.' });
    const project = await store.startTimeline(id, ceremony);
    if (!project) return res.status(404).json({ error: 'Not found.' });
    if (project.exists) return res.status(409).json({ error: 'This timeline already has lines. Remove them first to start over.' });
    res.json(await withGallery(project));
  });

  api.patch('/timeline/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { item, error } = cleanTimelineItem(req.body, false);
    if (error) return res.status(400).json({ error });
    const updated = await store.updateTimelineItem(id, item);
    if (!updated || !updated.id) return res.status(404).json({ error: 'Not found.' });
    res.json({ item: updated });
  });

  api.delete('/timeline/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    if (!(await store.deleteTimelineItem(id))) return res.status(404).json({ error: 'Not found.' });
    res.status(204).end();
  });

  api.post('/inquiries/:id/payments', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { payment, error } = cleanPayment(req.body, true);
    if (error) return res.status(400).json({ error });
    const created = await store.addPayment(id, payment);
    if (!created) return res.status(404).json({ error: 'Not found.' });
    res.status(201).json({ payment: created });
  });

  api.post('/inquiries/:id/payments/start', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const project = await store.startSchedule(id);
    if (!project) return res.status(404).json({ error: 'Not found.' });
    if (project.error) return res.status(409).json({ error: project.error });
    res.json(await withGallery(project));
  });

  api.patch('/payments/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const { payment, error } = cleanPayment(req.body, false);
    if (error) return res.status(400).json({ error });
    const updated = await store.updatePayment(id, payment);
    if (!updated) return res.status(404).json({ error: 'Not found.' });
    res.json({ payment: updated });
  });

  api.delete('/payments/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    if (!(await store.deletePayment(id))) return res.status(404).json({ error: 'Not found.' });
    res.status(204).end();
  });

  // Contracts: made for a couple, filled in here, signed by you, then signed by the couple on their link.
  api.get('/inquiries/:id/contracts', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    res.json({ contracts: await store.contractsFor(id) });
  });

  api.post('/inquiries/:id/contracts', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const contract = await store.createContract(id);
    if (!contract) return res.status(404).json({ error: 'Not found.' });
    res.status(201).json({ contract });
  });

  const contractAnswer = (res, result) => {
    if (!result) return res.status(404).json({ error: 'Not found.' });
    if (result.error) return res.status(409).json({ error: result.error, missing: result.missing });
    return res.json({ contract: result });
  };

  api.get('/contracts/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const contract = await store.contract(id);
    if (!contract) return res.status(404).json({ error: 'Not found.' });
    const found = await store.getInquiry(contract.inquiry_id);
    res.json({ contract, couple: found ? { id: found.inquiry.id, names: found.inquiry.names, email: found.inquiry.email, service: found.inquiry.fields?.collection } : null });
  });

  api.patch('/contracts/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const fields = (req.body || {}).fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return res.status(400).json({ error: 'Invalid request.' });
    contractAnswer(res, await store.saveContract(id, fields));
  });

  api.post('/contracts/:id/send', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    contractAnswer(res, await store.sendContract(id));
  });

  api.post('/contracts/:id/take-back', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    contractAnswer(res, await store.takeBackContract(id));
  });

  api.delete('/contracts/:id', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const result = await store.deleteContract(id);
    if (!result) return res.status(404).json({ error: 'Not found.' });
    if (result.error) return res.status(409).json({ error: result.error });
    res.status(204).end();
  });

  // The couple's own page: its link, and their questionnaire answers.
  api.get('/inquiries/:id/portal', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const link = await store.portalLink(id);
    if (!link) return res.status(404).json({ error: 'Not found.' });
    res.json({ url: `https://${req.hostname}/couple/${link.token}`, viewed_at: link.viewed_at, questionnaire: await store.questionnaire(id) });
  });

  api.post('/inquiries/:id/portal/timeline', async (req, res) => {
    const id = idParam(req, res);
    if (!id) return;
    const result = await store.timelineFromQuestionnaire(id);
    if (result.exists) return res.status(409).json({ error: 'The timeline already has moments. Remove them first to draft it from their answers.' });
    if (result.error) return res.status(409).json({ error: result.error });
    res.json(result);
  });

  // Reminder emails to couples: what's due, what failed and what goes out this week, each with the
  // email it would send, so it can also go out by hand from your own mail app.
  const sendingReminders = new Set();
  const withEmails = (req, list) => {
    const options = { origin: publicOrigin(req), canPay: Boolean(env.STRIPE_SECRET_KEY) };
    const add = (item) => {
      const preview=composeReminder(item, options);
      return {...item,portal_token:undefined,email_preview:preview,review:hash([item.key,item.email,preview,item.attempts,item.error])};
    };
    return { ...list, due: list.due.map(add), failed: list.failed.map(add), upcoming: list.upcoming.map(add) };
  };
  const reminderList = async (req) => {
    let list = await store.reminders();
    const needLinks = [...list.due, ...list.failed, ...list.upcoming].filter((item) => item.kind !== 'gallery' && !item.portal_token).map((item) => item.inquiry_id);
    if (needLinks.length) { await store.ensurePortalLinks(needLinks); list = await store.reminders(); }
    return withEmails(req, list);
  };
  api.get('/reminders', async (req, res) => {
    res.json({ sending: { ready: mail.ready, from: mail.from, reason: mail.reason }, ...(await reminderList(req)) });
  });
  api.put('/reminders/settings', async (req, res) => {
    if (!req.body || typeof req.body.paused !== 'boolean') return res.status(400).json({ error: 'Say whether reminders are paused.' });
    res.json({ paused: await store.setRemindersPaused(req.body.paused) });
  });
  // Skip one, mark one sent by hand, or send one now. Only a reminder on the current list can be acted on.
  api.post('/reminders/:action', async (req, res) => {
    const action = req.params.action;
    if (!['skip', 'sent', 'send'].includes(action)) return res.status(404).json({ error: 'Not found.' });
    const { inquiry_id: inquiryId, kind, ref = '' } = req.body || {};
    if (!ID.test(String(inquiryId || '')) || !REMINDER_KINDS[kind] || typeof ref !== 'string') return res.status(400).json({ error: 'Which reminder?' });
    const list = await reminderList(req);
    const item = [...list.due, ...list.failed, ...list.upcoming].find((entry) => entry.inquiry_id === String(inquiryId) && entry.kind === kind && entry.ref === ref);
    if (!item) return res.status(404).json({ error: 'That reminder isn’t waiting any more.' });
    if(sendingReminders.has(item.key))return res.status(409).json({error:'This reminder is already being sent.'});
    if (action === 'skip') {
      await store.recordReminder(inquiryId, kind, ref, 'skipped');
      return res.json({ ok: true });
    }
    if (action === 'sent') {
      await store.recordReminder(inquiryId, kind, ref, 'sent', { to: item.email, subject: item.email_preview.subject, actor: 'you' });
      return res.json({ ok: true });
    }
    if (!mail.ready) return res.status(409).json({ error: mail.reason });
    if (!item.can_email) return res.status(409).json({ error: 'There’s no email address for this couple.' });
    if(list.paused || item.day>list.today || req.body.approve!==true || req.body.review!==item.review)
      return res.status(409).json({error:'Read and approve the current reminder before sending.'});
    sendingReminders.add(item.key);
    try {
      try {
        await mail.send({ to: item.email, ...item.email_preview, idempotencyKey: hash([item.key, item.email, item.email_preview]) });
      } catch (error) {
        await store.recordReminder(inquiryId, kind, ref, 'failed', { to: item.email, subject: item.email_preview.subject, error: safeMessage(error) });
        return res.status(502).json({ error: 'Delivery unconfirmed. Check the provider before retrying.' });
      }
      await store.recordReminder(inquiryId, kind, ref, 'sent', { to: item.email, subject: item.email_preview.subject, actor: 'you' });
    } finally {
      sendingReminders.delete(item.key);
    }
    res.json({ ok: true });
  });

  // Your own signature, drawn once and put on every contract you send.
  api.get('/signature', async (req, res) => {
    res.json({ signature: await store.photographerSignature() });
  });
  api.put('/signature', express.json({ limit: '512kb' }), async (req, res) => {
    const result = await store.setPhotographerSignature((req.body || {}).signature);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  });

  api.get('/calendar', async (req, res) => {
    const { from, to } = req.query;
    if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to || Date.parse(to) - Date.parse(from) > 62 * 86400000) {
      return res.status(400).json({ error: 'Invalid date range.' });
    }
    res.json({ weddings: await store.calendar(from, to) });
  });

  api.get('/analytics', async (req, res) => {
    const range = has(RANGES, req.query.range) ? req.query.range : '30d';
    res.json(await store.analytics(range));
  });

  api.get('/archive', async (req, res) => {
    res.json({ tables: await store.legacyTables() });
  });

  api.get('/archive/:schema/:table', async (req, res) => {
    const pageNumber = Math.min(10000, Math.max(0, parseInt(req.query.page, 10) || 0));
    const result = await store.legacyRows(String(req.params.schema), String(req.params.table), pageNumber);
    if (!result) return res.status(404).json({ error: 'Not found.' });
    res.json(result);
  });

  // The whole dashboard as one SQLite file, to keep a copy somewhere other than Railway.
  api.get('/backup', async (req, res) => {
    const file = await store.snapshot();
    let stamp;
    try {
      stamp = new Intl.DateTimeFormat('en-CA', { timeZone: env.STUDIO_TIMEZONE || 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch (error) {
      stamp = new Date().toISOString().slice(0, 10);
    }
    res.set('Content-Type', 'application/vnd.sqlite3');
    res.download(file, `alex-claudio-studio-${stamp}.sqlite`, { cacheControl: false, headers: { 'Content-Type': 'application/vnd.sqlite3' } }, () => {
      fs.rm(file, { force: true }, () => {});
    });
  });

  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  router.use('/api', api);

  router.use((req, res) => res.status(404).type('text').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    const status = error.status || error.statusCode || 500;
    if (status >= 500) console.error('Studio dashboard error:', safeMessage(error));
    const message = status === 413 ? 'That is too large.' : status < 500 ? 'Invalid request.' : 'Something went wrong. Please try again.';
    if (req.originalUrl.startsWith('/admin/api/') && req.studio) {
      return res.status(status).json({ error: message, detail: status >= 500 ? safeMessage(error) : undefined });
    }
    res.status(status).type('text').send(message);
  });

  return router;
}

module.exports = { createAdminRouter, parseWeddingDate };
